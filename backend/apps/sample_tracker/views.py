import io
from datetime import date, datetime

import openpyxl
from django.db import transaction
from django.db.models.functions import Coalesce
from django.db.models import Count, Q
from django.http import FileResponse, HttpResponse
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound
from rest_framework.parsers import MultiPartParser, FormParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.files.drive_service import delete_file
from apps.requirements_app.models import Requirement
from .models import SampleTrackerRecord, SampleTrackerFile
from .serializers import SampleTrackerRecordSerializer, SampleTrackerFileSerializer
from .services import filled_products, product_summary, create_rows

TEMPLATE_COLUMNS = [
    'date', 'client_name', 'product_type', 'product_details',
    'sample_attempt_count', 'sample_approved', 'no_of_samples', 'feedback', 'sample_status', 'manufacturer', 'formulation_poc',
]

MAX_UPLOAD_SIZE_BYTES = 10 * 1024 * 1024  # 10 MB

_DATE_FORMATS = [
    '%Y-%m-%d', '%d-%m-%Y', '%d/%m/%Y', '%m/%d/%Y',
    '%b %Y', '%B %Y', '%b-%Y', '%B-%Y',
]


def _parse_date(raw):
    if raw is None or raw == '':
        return None
    if isinstance(raw, datetime):
        return raw.date()
    if isinstance(raw, date):
        return raw
    raw = str(raw).strip()
    for fmt in _DATE_FORMATS:
        try:
            return datetime.strptime(raw, fmt).date()
        except ValueError:
            continue
    return None


class SampleTrackerRecordViewSet(viewsets.ModelViewSet):
    serializer_class = SampleTrackerRecordSerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        qs = SampleTrackerRecord.objects.annotate(
            file_count=Count('files', filter=Q(files__kind='file')),
            image_count=Count('files', filter=Q(files__kind='image')),
            group_created=Coalesce('resample_of__created_at', 'created_at'),
            group_id=Coalesce('resample_of_id', 'id'),
        # Oldest first, with each row's resamples directly under it.
        ).order_by('group_created', 'group_id', 'created_at', 'id')
        q = self.request.query_params.get('q')
        if q:
            qs = qs.filter(
                Q(client_name__icontains=q) | Q(product_type__icontains=q) |
                Q(sample_no__icontains=q) | Q(product_details__icontains=q)
            )
        # Exact-match filters (the export uses this queryset too, so it follows them).
        params = self.request.query_params
        for field in ('formulation_poc', 'sample_status', 'sample_approved'):
            value = params.get(field)
            if value:
                qs = qs.filter(**{f'{field}__iexact': value})
        for param, lookup in (('date_from', 'date__gte'), ('date_to', 'date__lte')):
            raw = params.get(param)
            if raw:
                try:
                    qs = qs.filter(**{lookup: datetime.strptime(raw, '%Y-%m-%d').date()})
                except ValueError:
                    pass
        return qs

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)

    def destroy(self, request, *args, **kwargs):
        if request.user.role != 'admin':
            return Response({'detail': 'Only admin can delete.'}, status=403)
        return super().destroy(request, *args, **kwargs)

    @transaction.atomic
    def perform_destroy(self, record):
        # If an original is deleted, its oldest resample takes its place.
        heir = record.resamples.order_by('created_at', 'id').first()
        if heir:
            record.resamples.exclude(pk=heir.pk).update(resample_of=heir)
            SampleTrackerRecord.objects.filter(pk=heir.pk).update(
                resample_of=None, created_at=record.created_at,
            )
        record.delete()

    # ------------------------------------------------------------------
    # GET /api/sample-tracker/client-products/?name=
    # ------------------------------------------------------------------
    @action(detail=False, methods=['get'], url_path='client-products')
    def client_products(self, request):
        name = request.query_params.get('name', '').strip()
        if not name:
            return Response([])
        requirements = (
            Requirement.objects.filter(client__name__iexact=name)
            .select_related('client').prefetch_related('products')
        )
        options = []
        for requirement in requirements:
            for product in filled_products(requirement):
                product_type, product_details = product_summary(product)
                options.append({
                    'id': str(product.id),
                    'label': f'{product_type or product.body_part} {product.size} ({requirement.client.phone_no})',
                    'product_type': product_type,
                    'product_details': product_details,
                })
        return Response(options)

    # ------------------------------------------------------------------
    # GET /api/sample-tracker/export/  (same search as the list, all pages)
    # ------------------------------------------------------------------
    @action(detail=False, methods=['get'])
    def export(self, request):
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = 'Sample Tracker'
        ws.append([
            'Sr No.', 'Date', 'Client Name', 'Product Type', 'Product Details',
            'Sample Version No.', 'No of Samples', 'Sample Batch Code', 'Sample Approved',
            'Sample Status', 'Manufacturer', 'Formulation POC', 'User Feedback', 'Formula Sheet (doc)', 'Sample Texture (image)',
        ])
        statuses = dict(SampleTrackerRecord._meta.get_field('sample_status').choices)
        records = list(self.get_queryset().prefetch_related('files'))
        for record, row in zip(records, self.get_serializer(records, many=True).data):
            files = record.files.all()
            ws.append([
                row['serial'], record.date, record.client_name, record.product_type,
                record.product_details, record.sample_attempt_count, record.no_of_samples,
                record.sample_batch_code, record.sample_approved,
                statuses.get(record.sample_status, record.sample_status),
                record.manufacturer, record.formulation_poc, record.feedback,
                ', '.join(f.filename for f in files if f.kind == 'file'),
                ', '.join(f.filename for f in files if f.kind == 'image'),
            ])
            for cell in ws[ws.max_row]:
                # Keep text as text, so a value starting with "=" is never run as a formula.
                if isinstance(cell.value, str):
                    cell.data_type = 's'
                cell.alignment = openpyxl.styles.Alignment(vertical='top', wrap_text=True)
            ws.cell(row=ws.max_row, column=2).number_format = 'DD-MM-YYYY'
        for cell in ws[1]:
            cell.font = openpyxl.styles.Font(bold=True)
        widths = [8, 12, 22, 18, 40, 18, 14, 18, 16, 14, 24, 20, 30, 30, 30]
        for index, width in enumerate(widths, start=1):
            ws.column_dimensions[openpyxl.utils.get_column_letter(index)].width = width
        ws.freeze_panes = 'A2'

        buf = io.BytesIO()
        wb.save(buf)
        response = HttpResponse(
            buf.getvalue(),
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
        response['Content-Disposition'] = 'attachment; filename="sample_tracker.xlsx"'
        return response

    # ------------------------------------------------------------------
    # GET /api/sample-tracker/upload-template/
    # ------------------------------------------------------------------
    @action(detail=False, methods=['get'], url_path='upload-template')
    def download_template(self, request):
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = 'Sample Tracker'

        header_font = openpyxl.styles.Font(bold=True)
        header_fill = openpyxl.styles.PatternFill('solid', fgColor='FFF3CD')

        for col_idx, col_name in enumerate(TEMPLATE_COLUMNS, start=1):
            cell = ws.cell(row=1, column=col_idx, value=col_name)
            cell.font = header_font
            cell.fill = header_fill

        widths = [14, 22, 18, 30, 18, 16, 16, 30, 16, 28, 22]
        for col_idx, width in enumerate(widths, start=1):
            ws.column_dimensions[openpyxl.utils.get_column_letter(col_idx)].width = width

        hint_font = openpyxl.styles.Font(italic=True, color='888888')
        date_col = TEMPLATE_COLUMNS.index('date') + 1
        ws.cell(row=2, column=date_col, value='YYYY-MM-DD, DD-MM-YYYY, or month + year e.g. Feb 2026').font = hint_font

        sample = {
            'date': '2026-06-01',
            'client_name': 'Vedanshi',
            'product_type': 'Face Serum',
            'product_details': 'Vitamin C Serum, 30ml',
            'sample_attempt_count': 1,
            'sample_approved': 'Yes',
            'no_of_samples': 3,
            'feedback': 'Awaiting client review',
            'sample_status': 'Shipped',
            'manufacturer': 'Example Manufacturer',
            'formulation_poc': 'Example Name',
        }
        for col_idx, col_name in enumerate(TEMPLATE_COLUMNS, start=1):
            ws.cell(row=3, column=col_idx, value=sample[col_name])

        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)

        response = HttpResponse(
            buf.read(),
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
        response['Content-Disposition'] = 'attachment; filename="sample_tracker_template.xlsx"'
        return response

    # ------------------------------------------------------------------
    # POST /api/sample-tracker/bulk-upload/
    # ------------------------------------------------------------------
    @action(detail=False, methods=['post'], url_path='bulk-upload')
    def bulk_upload(self, request):
        file_obj = request.FILES.get('file')
        if not file_obj:
            return Response({'detail': 'No file provided. Send an Excel file as "file".'}, status=400)

        try:
            wb = openpyxl.load_workbook(file_obj, read_only=True, data_only=True)
        except Exception:
            return Response({'detail': 'Could not read the file. Please upload a valid .xlsx file.'}, status=400)

        ws = wb.active
        rows = list(ws.iter_rows(values_only=True))
        if not rows:
            return Response({'detail': 'The file is empty.'}, status=400)

        header_row = [str(c).strip().lower() if c is not None else '' for c in rows[0]]

        def col(name):
            try:
                return header_row.index(name)
            except ValueError:
                return None

        idx = {name: col(name) for name in TEMPLATE_COLUMNS}

        def cell(row_data, name):
            i = idx[name]
            if i is None or i >= len(row_data):
                return None
            v = row_data[i]
            return str(v).strip() if v is not None else None

        def int_or_none(row_data, name):
            v = cell(row_data, name)
            if v is None:
                return None
            try:
                number = int(float(v))
            except (ValueError, TypeError):
                return None
            # Counts cannot be negative; the database rejects them.
            return number if number >= 0 else None

        created = []
        to_create = []

        for row_num, row_data in enumerate(rows[1:], start=2):
            if all(v is None or str(v).strip() == '' for v in row_data):
                continue

            date_raw = row_data[idx['date']] if idx['date'] is not None and idx['date'] < len(row_data) else None
            parsed_date = _parse_date(date_raw)

            # Accept "User Testing", "user testing" or "user_testing" in the sheet.
            status_raw = cell(row_data, 'sample_status') or ''
            sample_status = status_raw.lower().replace(' ', '_')
            valid_statuses = dict(SampleTrackerRecord._meta.get_field('sample_status').choices)
            if sample_status not in valid_statuses:
                sample_status = ''

            # Tidy yes/no spellings to match the dropdown; keep anything else as typed.
            approved_raw = cell(row_data, 'sample_approved') or ''
            approved = {'yes': 'Yes', 'y': 'Yes', 'no': 'No', 'n': 'No'}.get(approved_raw.lower(), approved_raw)

            to_create.append(SampleTrackerRecord(
                sample_status=sample_status,
                date=parsed_date,
                client_name=cell(row_data, 'client_name') or '',
                product_type=cell(row_data, 'product_type') or '',
                product_details=cell(row_data, 'product_details') or '',
                sample_attempt_count=int_or_none(row_data, 'sample_attempt_count'),
                sample_approved=approved,
                manufacturer=cell(row_data, 'manufacturer') or '',
                formulation_poc=cell(row_data, 'formulation_poc') or '',
                no_of_samples=int_or_none(row_data, 'no_of_samples'),
                feedback=cell(row_data, 'feedback') or '',
                created_by=request.user,
            ))
            entry = {'row': row_num, 'client_name': cell(row_data, 'client_name') or '—'}
            warnings = []
            if date_raw and not parsed_date:
                warnings.append(f'Could not parse date "{date_raw}" — left blank')
            if status_raw and not sample_status:
                warnings.append(f'Unknown sample status "{status_raw}" — left blank')
            if warnings:
                entry['warning'] = '; '.join(warnings)
            created.append(entry)

        create_rows(to_create)
        wb.close()
        return Response({'created': created, 'skipped': []}, status=200)


class SampleTrackerFilesViewSet(viewsets.ViewSet):
    permission_classes = [IsAuthenticated]
    parser_classes = [MultiPartParser, FormParser]

    def list(self, request, sample_tracker_id=None):
        files = SampleTrackerFile.objects.filter(sample_tracker_record_id=sample_tracker_id).select_related('uploaded_by')
        kind = request.query_params.get('kind')
        if kind:
            files = files.filter(kind=kind)
        return Response(SampleTrackerFileSerializer(files, many=True).data)

    def create(self, request, sample_tracker_id=None):
        try:
            record = SampleTrackerRecord.objects.get(pk=sample_tracker_id)
        except SampleTrackerRecord.DoesNotExist:
            raise NotFound('Sample tracker record not found')

        kind = request.data.get('kind', 'file')
        if kind not in ('file', 'image'):
            return Response({'detail': 'kind must be file or image'}, status=status.HTTP_400_BAD_REQUEST)
        file_obj = request.FILES.get('file')
        if not file_obj:
            return Response({'detail': 'No file uploaded'}, status=status.HTTP_400_BAD_REQUEST)
        if kind == 'image' and not (file_obj.content_type or '').startswith('image/'):
            return Response({'detail': 'The image must be an image file (PNG, JPG, etc.).'}, status=status.HTTP_400_BAD_REQUEST)
        if file_obj.size > MAX_UPLOAD_SIZE_BYTES:
            return Response({'detail': 'File exceeds the 10 MB upload limit.'}, status=status.HTTP_400_BAD_REQUEST)

        file_record = SampleTrackerFile.objects.create(
            sample_tracker_record=record,
            file=file_obj,
            filename=file_obj.name,
            kind=kind,
            uploaded_by=request.user,
        )
        return Response(SampleTrackerFileSerializer(file_record).data, status=status.HTTP_201_CREATED)

    def destroy(self, request, pk=None, sample_tracker_id=None):
        if request.user.role != 'admin':
            return Response({'detail': 'Only admin can delete files.'}, status=status.HTTP_403_FORBIDDEN)
        try:
            file_record = SampleTrackerFile.objects.get(pk=pk, sample_tracker_record_id=sample_tracker_id)
        except SampleTrackerFile.DoesNotExist:
            raise NotFound()
        if file_record.file:
            file_record.file.delete(save=False)
        if file_record.drive_file_id:
            delete_file(file_record.drive_file_id)
        file_record.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    def download(self, request, pk=None, sample_tracker_id=None):
        try:
            file_record = SampleTrackerFile.objects.get(pk=pk, sample_tracker_record_id=sample_tracker_id)
        except SampleTrackerFile.DoesNotExist:
            raise NotFound()
        if not file_record.file:
            raise NotFound('This file is stored on Google Drive, not on the server.')
        return FileResponse(file_record.file.open('rb'), as_attachment=True, filename=file_record.filename)
