import logging
from django.db import transaction

logger = logging.getLogger(__name__)
from django.utils import timezone
from django.db.models import Q, Count, Exists, OuterRef, Prefetch
from rest_framework import viewsets, permissions, filters, status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.parsers import MultiPartParser, FormParser

from .models import (
    CRMProject, StageCompletion, SubStageCompletion,
    ProjectNote, ProjectFile, ProjectMilestone, KeyLearning, ProjectPayment,
    StandaloneTask, TaskComment, ResampleNote, _add_weekdays,
    compute_stage_rag, project_stage_rag_keys,
)
from .serializers import (
    CRMProjectListSerializer, CRMProjectDetailSerializer, CRMProjectWriteSerializer,
    StageCompletionSerializer, ProjectNoteSerializer, ProjectFileSerializer,
    ProjectMilestoneSerializer, KeyLearningSerializer, ProjectPaymentSerializer,
    TaskItemSerializer, StandaloneTaskSerializer, TaskCommentSerializer,
    ResampleNoteSerializer,
)
from .stage_definitions import (
    SAMPLE_PRE_LOOP, RESAMPLE_LOOP_BASE, SAMPLE_POST_APPROVAL,
    ORDER_PHASE_SECTIONS, SAMPLE_TOTAL_STAGES, ORDER_TOTAL_STAGES,
    MAX_RESAMPLE_CYCLES, BATCH_RESET_KEYS, STAGE_DISPLAY_MAP,
    get_loop_key, get_loop_stage_keys_for_cycle, ALL_INITIAL_STAGE_KEYS,
    ALL_ORDER_STAGE_KEYS,
)
from .consumers import broadcast_task_update
from .task_emails import send_task_assignment_email
from .timeline import build_timeline
from apps.sample_tracker.services import (
    add_resample_rows, add_rows_for_project, bookable_products, product_summary, resamplable_rows,
)


# ── Task payload helper ───────────────────────────────────────────────────────

def _build_stage_task_payload(sc, project):
    """Build a flat task payload for WebSocket broadcast (stage task)."""
    latest = sc.comments.order_by('-created_at').first()
    return {
        'id': str(sc.id),
        'task_type': 'stage',
        'stage_key': sc.stage_key,
        'stage_display': STAGE_DISPLAY_MAP.get(sc.stage_key, sc.stage_key),
        'title': STAGE_DISPLAY_MAP.get(sc.stage_key, sc.stage_key),
        'project_id': str(project.id),
        'project_no': project.project_no,
        'client_name': project.client.name,
        'client_phone': project.client.phone_no,
        'client_lead_status': project.client.lead_status,
        'client_lead_sub_status': project.client.lead_sub_status,
        'assigned_to_id': str(sc.assigned_to_id) if sc.assigned_to_id else None,
        'assigned_to_name': sc.assigned_to.name if sc.assigned_to else None,
        'assigned_to_user_id': str(sc.assigned_to.user_id) if sc.assigned_to and sc.assigned_to.user_id else None,
        'assigned_by_user_id': str(sc.assigned_by_id) if sc.assigned_by_id else None,
        'assigned_by_name': (
            getattr(sc.assigned_by, 'name', None) or sc.assigned_by.email
        ) if sc.assigned_by else None,
        'assigned_at': sc.assigned_at.isoformat() if sc.assigned_at else None,
        'priority': sc.priority,
        'planned_closure_date': sc.planned_closure_date.isoformat() if sc.planned_closure_date else None,
        'actual_closure_date': sc.actual_closure_date.isoformat() if sc.actual_closure_date else None,
        'task_status': sc.task_status,
        'task_status_display': dict(sc._meta.get_field('task_status').choices).get(sc.task_status, sc.task_status),
        'last_updated_at': sc.last_updated_at.isoformat() if sc.last_updated_at else None,
        'last_updated_by_name': (
            getattr(sc.last_updated_by, 'name', None) or sc.last_updated_by.email
        ) if sc.last_updated_by else None,
        'latest_comment': {
            'id': str(latest.id),
            'text': latest.text,
            'author_name': getattr(latest.author, 'name', None) if latest.author else None,
            'created_at': latest.created_at.isoformat(),
            'edited': latest.edited,
        } if latest else None,
    }


def _build_standalone_task_payload(task):
    """Build a flat task payload for WebSocket broadcast (standalone task)."""
    # Re-fetch with all relations so the payload is complete after any save
    task = (
        StandaloneTask.objects
        .select_related('project__client', 'client', 'assigned_to', 'assigned_by', 'last_updated_by')
        .prefetch_related('comments__author')
        .get(pk=task.pk)
    )
    latest = task.comments.order_by('-created_at').first()
    return {
        'id': str(task.id),
        'task_type': 'standalone',
        'stage_key': None,
        'title': task.title,
        'project_id': str(task.project_id) if task.project_id else None,
        'project_no': task.project.project_no if task.project else None,
        'client_name': task.client.name if task.client else None,
        'client_phone': task.client.phone_no if task.client else None,
        'client_lead_status': task.client.lead_status if task.client else None,
        'client_lead_sub_status': task.client.lead_sub_status if task.client else None,
        'assigned_to_id': str(task.assigned_to_id) if task.assigned_to_id else None,
        'assigned_to_name': task.assigned_to.name if task.assigned_to else None,
        'assigned_to_user_id': str(task.assigned_to.user_id) if task.assigned_to and task.assigned_to.user_id else None,
        'assigned_by_user_id': str(task.assigned_by_id) if task.assigned_by_id else None,
        'assigned_by_name': (
            getattr(task.assigned_by, 'name', None) or task.assigned_by.email
        ) if task.assigned_by else None,
        'assigned_at': task.assigned_at.isoformat() if task.assigned_at else None,
        'priority': task.priority,
        'planned_closure_date': task.planned_closure_date.isoformat() if task.planned_closure_date else None,
        'actual_closure_date': task.actual_closure_date.isoformat() if task.actual_closure_date else None,
        'task_status': task.task_status,
        'task_status_display': dict(task._meta.get_field('task_status').choices).get(task.task_status, task.task_status),
        'last_updated_at': task.last_updated_at.isoformat() if task.last_updated_at else None,
        'last_updated_by_name': (
            getattr(task.last_updated_by, 'name', None) or task.last_updated_by.email
        ) if task.last_updated_by else None,
        'latest_comment': {
            'id': str(latest.id),
            'text': latest.text,
            'author_name': getattr(latest.author, 'name', None) if latest.author else None,
            'created_at': latest.created_at.isoformat(),
            'edited': latest.edited,
        } if latest else None,
    }


# ── Milestone helpers ─────────────────────────────────────────────────────────

def _build_milestones(project: CRMProject):
    # ponytail: old date-based milestone rules removed; RAG now computed live per stage
    pass


def _refresh_milestone_statuses(project: CRMProject):
    milestones = list(project.milestones.all())
    for m in milestones:
        m.refresh_status()
    ProjectMilestone.objects.bulk_update(milestones, ['status'])


_compute_rag = compute_stage_rag  # single source of truth lives in models.py


# ── Stage status computation ──────────────────────────────────────────────────

def _build_stage_status(project: CRMProject, completion_map: dict) -> dict:
    """
    Compute the full stage status payload for a project.
    `completion_map`: {stage_key: StageCompletion} for all rows belonging to this project.
    """

    def _stage_info(key: str, display: str, extra: dict = None) -> dict:
        # ponytail: stages used to lock behind `not prev_complete`; any stage can now
        # be completed in any order, so is_locked is always False (kept in the payload
        # for frontend compatibility rather than ripping the field out everywhere).
        sc = completion_map.get(key)
        is_complete = sc.is_complete if sc else False
        return {
            'key': key,
            'display': display,
            **(extra or {}),
            'is_complete': is_complete,
            'is_locked': False,
            'completed_at': sc.completed_at.isoformat() if sc and sc.completed_at else None,
            'completed_by_name': (
                getattr(sc.completed_by, 'name', None) or
                getattr(sc.completed_by, 'email', None)
            ) if sc and sc.completed_by else None,
            'assigned_to_id': str(sc.assigned_to_id) if sc and sc.assigned_to_id else None,
            'assigned_to_name': sc.assigned_to.name if sc and sc.assigned_to else None,
            'task_status': sc.task_status if sc else 'not_started',
        }

    cycle = project.resample_cycle

    # -- Sample pre-loop --
    pre_loop = [_stage_info(s['key'], s['display']) for s in SAMPLE_PRE_LOOP]

    # -- Resample loop cycles --
    loop_cycles = []
    for c in range(1, cycle + 1):
        stages = []
        is_active = (c == cycle)
        for s in RESAMPLE_LOOP_BASE:
            key = get_loop_key(s['key'], c)
            extra = {'is_approval_gate': True} if s.get('is_approval_gate') else {}
            info = _stage_info(key, s['display'], extra)
            info['rag_status'] = _compute_rag(s['key'], c, completion_map)
            stages.append(info)
        loop_cycles.append({'cycle': c, 'is_active': is_active, 'stages': stages})

    # Current cycle's approval gate
    approval_key = get_loop_key('sample_approved', cycle)
    approval_complete = completion_map.get(approval_key) and completion_map[approval_key].is_complete

    # -- Post-approval --
    # Still gated behind the approval decision (a business outcome, not a plain
    # completion order) — the sample-approve/reject workflow is unaffected by
    # the free-form stage completion change.
    show_post_approval = approval_complete  # only show after sample approved = Yes
    post_approval = [_stage_info(s['key'], s['display']) for s in SAMPLE_POST_APPROVAL]

    post_approval_complete = all(s['is_complete'] for s in post_approval) if show_post_approval else False
    sample_phase_complete = post_approval_complete  # sample phase done when post-approval done

    # -- Order phase sections --
    # Any stage in any section can be completed at any time (see complete_stage /
    # complete_section — they auto-flip phase/order_booked so dashboard bucketing
    # stays consistent even if order stages get ticked before the sample phase).
    order_sections = []
    for sec in ORDER_PHASE_SECTIONS:
        sec_stages = []
        for s in sec['stages']:
            info = _stage_info(s['key'], s['display'])
            info['rag_status'] = _compute_rag(s['key'], 1, completion_map)
            sec_stages.append(info)
        is_section_complete = all(s['is_complete'] for s in sec_stages)
        order_sections.append({
            'key': sec['key'],
            'display': sec['display'],
            'is_locked': False,
            'is_section_complete': is_section_complete,
            'stages': sec_stages,
        })

    # -- Progress --
    completed_keys = {k for k, sc in completion_map.items() if sc.is_complete}
    sample_done = (
        sum(1 for s in SAMPLE_PRE_LOOP if s['key'] in completed_keys) +
        sum(1 for s in RESAMPLE_LOOP_BASE if get_loop_key(s['key'], cycle) in completed_keys) +
        sum(1 for s in SAMPLE_POST_APPROVAL if s['key'] in completed_keys)
    )
    order_done = sum(
        1 for sec in ORDER_PHASE_SECTIONS for s in sec['stages'] if s['key'] in completed_keys
    )
    total = SAMPLE_TOTAL_STAGES + ORDER_TOTAL_STAGES
    overall_pct = round(((sample_done + order_done) / total) * 100)

    # Resample notes keyed by cycle_from for direct frontend lookup
    notes_map = {}
    for note in project.resample_notes.select_related('author').all():
        notes_map[str(note.cycle_from)] = {
            'id': str(note.id),
            'reason': note.reason,
            'author_name': (getattr(note.author, 'name', None) or note.author.email) if note.author else None,
            'created_at': note.created_at.isoformat(),
            'updated_at': note.updated_at.isoformat(),
        }

    return {
        'phase': project.phase,
        'resample_cycle': cycle,
        'max_cycles': MAX_RESAMPLE_CYCLES,
        'order_booking_steps': project.order_booking_steps or {},
        'order_booked': project.order_booked,
        'sample_phase_complete': sample_phase_complete,
        'sample_rejected': project.sample_rejected,
        'resample_notes': notes_map,
        'sample_phase': {
            'pre_loop': pre_loop,
            'loop_cycles': loop_cycles,
            'post_approval': post_approval,
            'show_post_approval': show_post_approval,
        },
        'order_phase': {
            'locked': False,
            'sections': order_sections,
        },
        'progress': {
            'sample_done': sample_done,
            'sample_total': SAMPLE_TOTAL_STAGES,
            'order_done': order_done,
            'order_total': ORDER_TOTAL_STAGES,
            'overall_pct': overall_pct,
        },
    }


def _ensure_order_phase(project: CRMProject) -> None:
    """
    Completing an order-phase stage commits the project to the order phase,
    regardless of whether the sample phase finished first — keeps `phase`/
    `order_booked` bucketing (dashboard segments, phase filters) consistent
    even when stages are completed out of order.
    """
    if not project.order_booked:
        project.order_booked = True
        project.phase = 'order'
        project.save(update_fields=['order_booked', 'phase', 'updated_at'])


# Each "X Pending" pipeline card = stage_key is complete but `next` isn't yet.
# `loop` stages live inside the resample cycle and need the cycle suffix applied.
PENDING_STAGE_DEFS = {
    'formula_pending':    {'next': 'formula_made',        'loop': True,  'phase': 'sample'},
    'sample_in_pipeline': {'next': 'sample_created',       'loop': True,  'phase': 'sample'},
    'pickup_pending':     {'next': 'shipment_created',     'loop': True,  'phase': 'sample'},
    'production_pending': {'next': 'production_initiated', 'loop': False, 'phase': 'order'},
    'pkg_pending':        {'next': 'pkg_req_captured',     'loop': False, 'phase': 'order'},
    'pkg_order_pending':  {'next': 'pkg_ordered',          'loop': False, 'phase': 'order'},
}

# Keys needed for pipeline card filtering — all cycles for loop-based stages.
PIPELINE_STAGE_KEYS = [
    get_loop_key(base, cycle)
    for cycle in range(1, MAX_RESAMPLE_CYCLES + 1)
    for def_key, d in PENDING_STAGE_DEFS.items() if d['loop']
    for base in (def_key, d['next'])
] + [
    key
    for d in PENDING_STAGE_DEFS.values() if not d['loop']
    for key in (d['next'],)
] + [def_key for def_key, d in PENDING_STAGE_DEFS.items() if not d['loop']]

# ── Pipeline helpers ──────────────────────────────────────────────────────────

def _sc_map(project):
    """Return {stage_key: is_complete} for all stage_completions on a project."""
    return {sc.stage_key: sc.is_complete for sc in project.stage_completions.all()}


def _is_pending(p, sc, def_key):
    d = PENDING_STAGE_DEFS[def_key]
    cycle = p.resample_cycle if d['loop'] else 1
    stage_key = get_loop_key(def_key, cycle) if d['loop'] else def_key
    next_key = get_loop_key(d['next'], cycle) if d['loop'] else d['next']
    return sc.get(stage_key, False) and not sc.get(next_key, False)


def _pipeline_counts(qs, def_keys):
    """Return {def_key: count} of projects matching each pending definition."""
    counts = {k: 0 for k in def_keys}
    for p in qs:
        sc = _sc_map(p)
        for k in def_keys:
            if _is_pending(p, sc, k):
                counts[k] += 1
    return counts


def _filter_pipeline(projects, filter_key):
    """Filter a list of CRMProject objects to those matching the pipeline filter."""
    return [p for p in projects if _is_pending(p, _sc_map(p), filter_key)]


# ── ViewSet ───────────────────────────────────────────────────────────────────

class CRMProjectViewSet(viewsets.ModelViewSet):
    permission_classes = [permissions.IsAuthenticated]
    filter_backends = [filters.SearchFilter, filters.OrderingFilter]
    search_fields = ['project_no', 'client__name', 'client__company_name', 'client__phone_no']
    ordering_fields = ['created_at', 'phase', 'start_date']

    def get_queryset(self):
        qs = CRMProject.objects.select_related(
            'client', 'sales_poc', 'formulation_poc', 'created_by'
        ).prefetch_related(
            'stage_completions', 'milestones',
            'manufacturers', 'vendor_links__vendor',
        )
        phase = self.request.query_params.get('phase')
        if phase:
            qs = qs.filter(phase=phase)
        # Legacy: keep ?stage= filter working by mapping to project_stage
        stage = self.request.query_params.get('stage')
        if stage:
            qs = qs.filter(project_stage=stage)
        client = self.request.query_params.get('client')
        if client:
            qs = qs.filter(client__phone_no=client)
        client_lead_status = self.request.query_params.get('client_lead_status')
        if client_lead_status:
            qs = qs.filter(client__lead_status=client_lead_status)
        client_lead_sub_status = self.request.query_params.get('client_lead_sub_status')
        if client_lead_sub_status:
            qs = qs.filter(client__lead_sub_status=client_lead_sub_status)
        poc = self.request.query_params.get('poc')
        if poc:
            qs = qs.filter(Q(sales_poc_id=poc) | Q(formulation_poc_id=poc))
        source_req = self.request.query_params.get('source_requirement')
        if source_req:
            qs = qs.filter(source_requirement_id=source_req)
        return qs

    def get_serializer_class(self):
        if self.action == 'list':
            return CRMProjectListSerializer
        if self.action in ('create', 'update', 'partial_update'):
            return CRMProjectWriteSerializer
        return CRMProjectDetailSerializer

    def retrieve(self, request, *args, **kwargs):
        instance = self.get_object()
        _refresh_milestone_statuses(instance)
        serializer = self.get_serializer(instance)
        return Response(serializer.data)

    def perform_create(self, serializer):
        project = serializer.save()
        # Pre-create all StageCompletion rows
        StageCompletion.objects.bulk_create([
            StageCompletion(project=project, stage_key=k)
            for k in ALL_INITIAL_STAGE_KEYS
        ], ignore_conflicts=True)
        if project.sample_booked_date:
            _build_milestones(project)

    def perform_update(self, serializer):
        old_date = serializer.instance.sample_booked_date
        project = serializer.save()
        if project.sample_booked_date and project.sample_booked_date != old_date:
            _build_milestones(project)

    def destroy(self, request, *args, **kwargs):
        if request.user.role != 'admin':
            return Response({'detail': 'Only admin can delete.'}, status=403)
        return super().destroy(request, *args, **kwargs)

    # ── Stage status endpoint ─────────────────────────────────────────────────

    @action(detail=True, methods=['get'], url_path='stage-status')
    def stage_status(self, request, pk=None):
        """Return the full computed stage structure with lock states."""
        project = self.get_object()
        completion_map = {
            sc.stage_key: sc
            for sc in project.stage_completions.select_related('completed_by', 'assigned_to').all()
        }
        return Response(_build_stage_status(project, completion_map))

    @action(detail=True, methods=['get'], url_path='sample-products')
    def sample_products(self, request, pk=None):
        """Products to choose from when marking Sample Booked."""
        rows = []
        for product in bookable_products(self.get_object()):
            product_type, product_details = product_summary(product)
            rows.append({'id': str(product.id), 'product_type': product_type,
                         'product_details': product_details})
        return Response(rows)

    @action(detail=True, methods=['get'])
    def timeline(self, request, pk=None):
        return Response(build_timeline(self.get_object()))

    # ── Stage completion ──────────────────────────────────────────────────────

    @action(detail=True, methods=['post'], url_path='complete-stage')
    def complete_stage(self, request, pk=None):
        """Mark a flat stage complete or incomplete."""
        project = self.get_object()
        stage_key = request.data.get('stage_key', '').strip()
        is_complete_raw = request.data.get('is_complete', True)
        if isinstance(is_complete_raw, str):
            is_complete = is_complete_raw.lower() in ('true', '1', 't', 'y', 'yes')
        else:
            is_complete = bool(is_complete_raw)

        if not stage_key:
            return Response({'detail': 'stage_key is required.'}, status=400)

        product_ids = request.data.get('product_ids')
        if product_ids is not None:
            if not isinstance(product_ids, list) or not product_ids:
                return Response({'detail': 'Choose at least one product.'}, status=400)
            product_ids = {str(i) for i in product_ids}

        sc, _ = StageCompletion.objects.get_or_create(project=project, stage_key=stage_key)
        sc.is_complete = is_complete
        sc.completed_at = timezone.now() if is_complete else None
        sc.completed_by = request.user if is_complete else None
        
        update_fields = ['is_complete', 'completed_at', 'completed_by']
        
        if is_complete:
            sc.task_status = 'marked_done'
            sc.actual_closure_date = timezone.now().date()
            update_fields.extend(['task_status', 'actual_closure_date'])

        sc.save(update_fields=update_fields)

        if is_complete and stage_key == 'sample_booked':
            add_rows_for_project(project, request.user, product_ids)

        if is_complete:
            if stage_key in ALL_ORDER_STAGE_KEYS:
                _ensure_order_phase(project)
            project.project_stage = stage_key
            project.save(update_fields=['project_stage', 'updated_at'])

        completion_map = {
            s.stage_key: s
            for s in StageCompletion.objects.filter(project=project)
        }
        return Response(_build_stage_status(project, completion_map))

    @action(detail=True, methods=['post'], url_path='complete-section')
    def complete_section(self, request, pk=None):
        """Mark all stages in an Order Phase section complete in one transaction."""
        project = self.get_object()
        section_key = request.data.get('section_key', '').strip()

        if not section_key:
            return Response({'detail': 'section_key is required.'}, status=400)

        section = next((s for s in ORDER_PHASE_SECTIONS if s['key'] == section_key), None)
        if not section:
            return Response({'detail': f'Unknown section_key: {section_key}'}, status=400)

        _ensure_order_phase(project)

        stage_keys = [s['key'] for s in section['stages']]
        now = timezone.now()

        # Bulk upsert — create missing rows then update all in one query
        StageCompletion.objects.bulk_create(
            [StageCompletion(project=project, stage_key=k) for k in stage_keys],
            ignore_conflicts=True,
        )
        StageCompletion.objects.filter(
            project=project, stage_key__in=stage_keys
        ).update(
            is_complete=True,
            completed_at=now,
            completed_by=request.user,
            task_status='marked_done',
            actual_closure_date=now.date()
        )

        # Advance project_stage to the last key in the section
        project.project_stage = stage_keys[-1]
        project.save(update_fields=['project_stage', 'updated_at'])

        # Return the full updated stage status so the frontend can refresh in one go
        completion_map = {
            sc.stage_key: sc
            for sc in StageCompletion.objects.filter(project=project)
        }
        return Response(_build_stage_status(project, completion_map))

    # ── Sample approval gate ──────────────────────────────────────────────────

    @action(detail=True, methods=['get'], url_path='resample-samples')
    def resample_samples(self, request, pk=None):
        """Booked samples that can be chosen for resampling."""
        return Response([
            {
                'id': str(row.id),
                'product_type': row.product_type,
                'product_details': row.product_details,
                'sample_batch_code': row.sample_batch_code,
            }
            for row in resamplable_rows(self.get_object())
        ])

    @action(detail=True, methods=['post'], url_path='approve-sample')
    def approve_sample(self, request, pk=None):
        """
        Mark sample as approved (Yes), rejected with resample (No), or rejected
        permanently with no resample (Other — client doesn't want to resample).
        """
        project = self.get_object()
        approved_raw = request.data.get('approved')
        if approved_raw is None:
            return Response({'detail': 'approved (bool) is required.'}, status=400)

        is_other = isinstance(approved_raw, str) and approved_raw.lower() == 'other'
        if isinstance(approved_raw, str):
            approved = approved_raw.lower() in ('true', '1', 't', 'y', 'yes')
        else:
            approved = bool(approved_raw)

        cycle = project.resample_cycle
        approval_key = get_loop_key('sample_approved', cycle)

        if is_other:
            reason = (request.data.get('reason') or '').strip()
            if not reason:
                return Response({'detail': 'A reason is required.'}, status=400)

            sc, _ = StageCompletion.objects.get_or_create(project=project, stage_key=approval_key)
            sc.is_complete = False
            sc.save(update_fields=['is_complete'])

            project.sample_rejected = True
            project.save(update_fields=['sample_rejected', 'updated_at'])

            ProjectNote.objects.create(
                project=project,
                text=f'[SAMPLE REJECTED] {reason}',
                added_by=request.user,
            )
        elif approved:
            sc, _ = StageCompletion.objects.get_or_create(project=project, stage_key=approval_key)
            sc.is_complete = True
            sc.completed_at = timezone.now()
            sc.completed_by = request.user
            sc.task_status = 'marked_done'
            sc.actual_closure_date = timezone.now().date()
            sc.save(update_fields=['is_complete', 'completed_at', 'completed_by', 'task_status', 'actual_closure_date'])
            project.project_stage = approval_key
            project.save(update_fields=['project_stage', 'updated_at'])
        else:
            if cycle >= MAX_RESAMPLE_CYCLES:
                return Response(
                    {'detail': f'Maximum resample cycles ({MAX_RESAMPLE_CYCLES}) reached.'},
                    status=400,
                )
            # Require a reason for the resample
            reason = (request.data.get('reason') or '').strip()
            if not reason:
                return Response({'detail': 'A resample reason is required.'}, status=400)

            booked = {str(row.id) for row in resamplable_rows(project)}
            sample_ids = request.data.get('sample_ids') or []
            if booked and not (
                isinstance(sample_ids, list) and sample_ids
                and all(str(i) in booked for i in sample_ids)
            ):
                return Response({'detail': 'Choose which booked samples need resampling.'}, status=400)

            # Mark current approval as explicitly not complete (stays False)
            sc, _ = StageCompletion.objects.get_or_create(project=project, stage_key=approval_key)
            sc.is_complete = False
            sc.save(update_fields=['is_complete'])

            # Create next cycle's stage rows
            next_cycle = cycle + 1
            new_stages = get_loop_stage_keys_for_cycle(next_cycle)
            StageCompletion.objects.bulk_create(
                [StageCompletion(project=project, stage_key=s['key']) for s in new_stages],
                ignore_conflicts=True,
            )
            project.resample_cycle = next_cycle
            project.project_stage = get_loop_key('formula_pending', next_cycle)
            project.save(update_fields=['resample_cycle', 'project_stage', 'updated_at'])

            # Record the resample reason
            from .models import ResampleNote
            ResampleNote.objects.update_or_create(
                project=project,
                cycle_from=cycle,
                defaults={'reason': reason, 'author': request.user},
            )

            sample_feedback = request.data.get('sample_feedback')
            if not isinstance(sample_feedback, dict):
                sample_feedback = {}
            add_resample_rows(project, request.user, {str(i) for i in sample_ids}, reason, sample_feedback)

            # Auto-post a tagged ProjectNote for the audit trail
            ProjectNote.objects.create(
                project=project,
                text=f'[RESAMPLE|Cycle {next_cycle}] {reason}',
                added_by=request.user,
            )

        completion_map = {
            sc.stage_key: sc
            for sc in project.stage_completions.select_related('completed_by', 'assigned_to').all()
        }
        return Response(_build_stage_status(project, completion_map))

    # ── Order gate ────────────────────────────────────────────────────────────

    @action(detail=True, methods=['post'], url_path='set-order-gate')
    def set_order_gate(self, request, pk=None):
        """Set order booking steps and order booked status."""
        project = self.get_object()
        steps = request.data.get('order_booking_steps', {})
        order_booked_raw = request.data.get('order_booked', False)
        if isinstance(order_booked_raw, str):
            order_booked = order_booked_raw.lower() in ('true', '1', 't', 'y', 'yes')
        else:
            order_booked = bool(order_booked_raw)

        newly_booked = order_booked and not project.order_booked
        project.order_booking_steps = steps if isinstance(steps, dict) else {}
        project.order_booked = order_booked
        # Only on first booking, so saving a booked project keeps its current stage.
        if newly_booked:
            project.phase = 'order'
            project.project_stage = 'pkg_req_captured'
        project.save(update_fields=['order_booking_steps', 'order_booked', 'phase', 'project_stage', 'updated_at'])

        completion_map = {
            sc.stage_key: sc
            for sc in project.stage_completions.select_related('completed_by', 'assigned_to').all()
        }
        return Response(_build_stage_status(project, completion_map))

    # ── Batch testing reset ───────────────────────────────────────────────────

    @action(detail=True, methods=['post'], url_path='reset-batch')
    def reset_batch(self, request, pk=None):
        """Reset batch testing stages in-place (batch failure)."""
        project = self.get_object()
        StageCompletion.objects.filter(
            project=project, stage_key__in=BATCH_RESET_KEYS
        ).update(is_complete=False, completed_at=None, completed_by=None)

        completion_map = {
            sc.stage_key: sc
            for sc in project.stage_completions.select_related('completed_by', 'assigned_to').all()
        }
        return Response(_build_stage_status(project, completion_map))

    # ── Dashboard & health ────────────────────────────────────────────────────

    # ── Task assignment ───────────────────────────────────────────────────────

    @action(detail=True, methods=['post'], url_path='assign-stage')
    def assign_stage(self, request, pk=None):
        """Assign a stage task to an InternalTeamMember, with optional comment."""
        project = self.get_object()
        stage_key = request.data.get('stage_key', '').strip()
        assigned_to_id = request.data.get('assigned_to')
        priority = request.data.get('priority', 'medium')
        planned_closure_date = request.data.get('planned_closure_date') or None
        if planned_closure_date:
            from datetime import datetime
            try:
                planned_closure_date = datetime.strptime(str(planned_closure_date), '%Y-%m-%d').date()
            except ValueError:
                return Response({'detail': 'Invalid date format for planned_closure_date. Use YYYY-MM-DD.'}, status=400)
                
        comment_text = (request.data.get('comment') or '').strip()

        if not stage_key:
            return Response({'detail': 'stage_key is required.'}, status=400)
        if not assigned_to_id:
            return Response({'detail': 'assigned_to is required.'}, status=400)

        try:
            from apps.crm_master_data.models import InternalTeamMember
            member = InternalTeamMember.objects.get(id=assigned_to_id)
        except (InternalTeamMember.DoesNotExist, Exception):
            return Response({'detail': 'Team member not found.'}, status=400)

        now = timezone.now()
        sc, _ = StageCompletion.objects.get_or_create(project=project, stage_key=stage_key)
        sc.assigned_to = member
        sc.assigned_at = now
        sc.assigned_by = request.user
        sc.priority = priority
        sc.planned_closure_date = planned_closure_date
        sc.last_updated_at = now
        sc.last_updated_by = request.user
        sc.save(update_fields=[
            'assigned_to', 'assigned_at', 'assigned_by',
            'priority', 'planned_closure_date',
            'last_updated_at', 'last_updated_by',
        ])

        if comment_text:
            TaskComment.objects.create(stage_task=sc, text=comment_text, author=request.user)

        sc.refresh_from_db()

        send_task_assignment_email(
            member,
            task_title=STAGE_DISPLAY_MAP.get(stage_key, stage_key),
            context_label=project.project_no,
            priority=sc.priority,
            planned_closure_date=sc.planned_closure_date,
            assigned_by=request.user,
        )

        task_payload = _build_stage_task_payload(sc, project)
        broadcast_task_update(task_payload)
        return Response(task_payload)

    @action(detail=True, methods=['patch'], url_path='update-planned-date')
    def update_planned_date(self, request, pk=None):
        """Update planned_closure_date for a stage task (admin or assigner only)."""
        project = self.get_object()
        stage_key = request.data.get('stage_key', '').strip()
        if not stage_key:
            return Response({'detail': 'stage_key is required.'}, status=400)

        sc = StageCompletion.objects.filter(project=project, stage_key=stage_key).first()
        if not sc:
            return Response({'detail': 'Task not found.'}, status=404)

        if request.user.role != 'admin' and sc.assigned_by != request.user:
            return Response(
                {'detail': 'Only admin or the person who assigned this task can change the planned date.'},
                status=403,
            )

        raw = request.data.get('planned_closure_date')
        if raw:
            from datetime import datetime
            try:
                sc.planned_closure_date = datetime.strptime(str(raw), '%Y-%m-%d').date()
            except ValueError:
                return Response({'detail': 'Invalid date format. Use YYYY-MM-DD.'}, status=400)
        else:
            sc.planned_closure_date = None
            
        sc.last_updated_at = timezone.now()
        sc.last_updated_by = request.user
        sc.save(update_fields=['planned_closure_date', 'last_updated_at', 'last_updated_by'])

        sc.refresh_from_db()
        task_payload = _build_stage_task_payload(sc, project)
        broadcast_task_update(task_payload)
        return Response(task_payload)

    @action(detail=True, methods=['patch'], url_path='task-status')
    def task_status_update(self, request, pk=None):
        """Update the task_status for a stage (assigned person + admin only)."""
        project = self.get_object()
        stage_key = request.data.get('stage_key', '').strip()
        new_status = request.data.get('task_status', '').strip()

        valid_statuses = ['not_started', 'wip', 'pending', 'marked_done', 'closed']
        if not stage_key:
            return Response({'detail': 'stage_key is required.'}, status=400)
        if new_status not in valid_statuses:
            return Response({'detail': f'task_status must be one of {valid_statuses}.'}, status=400)

        try:
            sc = StageCompletion.objects.select_related(
                'assigned_to__user', 'project__client'
            ).get(project=project, stage_key=stage_key)
        except StageCompletion.DoesNotExist:
            return Response({'detail': 'Stage not found for this project.'}, status=404)

        # Permission: only assignee or admin
        if request.user.role != 'admin':
            assignee_user = sc.assigned_to.user if sc.assigned_to else None
            if assignee_user != request.user:
                return Response({'detail': 'Only the assigned person or admin can update task status.'}, status=403)

        now = timezone.now()
        sc.task_status = new_status
        sc.last_updated_at = now
        sc.last_updated_by = request.user
        update_fields = ['task_status', 'last_updated_at', 'last_updated_by']

        if new_status == 'closed' and not sc.actual_closure_date:
            sc.actual_closure_date = now.date()
            update_fields.append('actual_closure_date')

        sc.save(update_fields=update_fields)

        task_payload = _build_stage_task_payload(sc, project)
        broadcast_task_update(task_payload)
        return Response(task_payload)

    # ── Dashboard & health ────────────────────────────────────────────────────

    @action(detail=False, methods=['get'])
    def dashboard_stats(self, request):
        qs = CRMProject.objects.all()
        # Delay status is computed live per-stage (RAG), not from the unused ProjectMilestone
        # table — prefetch stage_completions once to avoid N+1 while checking each project.
        delayed_projects = sum(
            1 for p in CRMProject.objects.prefetch_related(
                Prefetch(
                    'stage_completions',
                    queryset=StageCompletion.objects.only(
                        'id', 'project_id', 'stage_key', 'is_complete', 'completed_at',
                    ),
                )
            ).only('id', 'resample_cycle')
            if project_stage_rag_keys(p)['red']
        )

        order_total = len(ALL_ORDER_STAGE_KEYS)
        sample_count = qs.filter(phase='sample').count()
        order_count  = qs.filter(phase='order').count()  # computed once, reused below
        completed_orders = qs.filter(phase='order').annotate(
            order_done=Count(
                'stage_completions',
                filter=Q(
                    stage_completions__stage_key__in=ALL_ORDER_STAGE_KEYS,
                    stage_completions__is_complete=True,
                )
            )
        ).filter(order_done=order_total).count()

        sample_keys = [k for k, d in PENDING_STAGE_DEFS.items() if d['phase'] == 'sample']
        order_keys = [k for k, d in PENDING_STAGE_DEFS.items() if d['phase'] == 'order']
        stage_prefetch = Prefetch(
            'stage_completions',
            queryset=StageCompletion.objects.filter(
                stage_key__in=PIPELINE_STAGE_KEYS
            ).only('id', 'project_id', 'stage_key', 'is_complete'),
        )
        pipeline = {
            **_pipeline_counts(
                CRMProject.objects.filter(phase='sample').prefetch_related(stage_prefetch).only('id', 'resample_cycle'),
                sample_keys,
            ),
            **_pipeline_counts(
                CRMProject.objects.filter(phase='order').prefetch_related(stage_prefetch).only('id', 'resample_cycle'),
                order_keys,
            ),
        }
        return Response({
            'stage_distribution': {'Sample Phase': sample_count, 'Order Phase': order_count},
            'total_projects': sample_count + order_count,
            'delayed_projects': delayed_projects,
            'pipeline': pipeline,
            'phase_breakdown': {
                'sample': sample_count,
                'order_active': order_count - completed_orders,
                'completed': completed_orders,
            },
        })

    @action(detail=False, methods=['get'])
    def health_table(self, request):
        qs = (
            CRMProject.objects
            .select_related('client', 'sales_poc', 'formulation_poc')
            .prefetch_related(
                Prefetch(
                    'stage_completions',
                    queryset=StageCompletion.objects.only(
                        'id', 'project_id', 'stage_key', 'is_complete', 'completed_at',
                    ),
                ),
                Prefetch(
                    'milestones',
                    queryset=ProjectMilestone.objects.only(
                        'id', 'project_id', 'milestone_key', 'milestone_display',
                        'planned_date', 'actual_date', 'status',
                    ),
                ),
                'manufacturers', 'vendor_links__vendor',
            )
        )
        return Response(CRMProjectListSerializer(qs, many=True).data)

    @action(detail=False, methods=['get'], url_path='pipeline-projects')
    def pipeline_projects(self, request):
        filter_key = request.query_params.get('filter')
        if filter_key != 'delayed' and filter_key not in PENDING_STAGE_DEFS:
            return Response({'error': 'Invalid filter'}, status=400)

        if filter_key == 'delayed':
            projects = [
                p for p in CRMProject.objects
                .prefetch_related('milestones', 'stage_completions')
                .select_related('client')
                if project_stage_rag_keys(p)['red']
            ]
            return Response(CRMProjectListSerializer(projects, many=True).data)

        phase = PENDING_STAGE_DEFS[filter_key]['phase']
        all_projects = list(
            CRMProject.objects.filter(phase=phase)
            .prefetch_related('milestones', 'stage_completions')
            .select_related('client')
        )
        projects = _filter_pipeline(all_projects, filter_key)
        return Response(CRMProjectListSerializer(projects, many=True).data)

    @action(detail=True, methods=['get'], url_path='similar-learnings')
    def similar_learnings(self, request, pk=None):
        project = self.get_object()
        manufacturer_ids = list(project.manufacturers.values_list('id', flat=True))
        q = Q(project__client=project.client)
        if manufacturer_ids:
            q |= Q(project__manufacturers__id__in=manufacturer_ids)
        similar_qs = KeyLearning.objects.filter(q).exclude(
            project=project
        ).select_related('project', 'created_by').distinct().order_by('-created_at')[:20]
        return Response(KeyLearningSerializer(similar_qs, many=True).data)


# ── Supporting ViewSets ───────────────────────────────────────────────────────

class ProjectNoteViewSet(viewsets.ModelViewSet):
    serializer_class = ProjectNoteSerializer
    permission_classes = [permissions.IsAuthenticated]
    http_method_names = ['get', 'post', 'head', 'options']

    def get_queryset(self):
        qs = ProjectNote.objects.select_related('added_by')
        project_id = self.request.query_params.get('project')
        stage_key = self.request.query_params.get('stage_key')
        if project_id:
            qs = qs.filter(project_id=project_id)
        if stage_key:
            qs = qs.filter(stage_key=stage_key)
        return qs

    def perform_create(self, serializer):
        serializer.save(added_by=self.request.user)


class ProjectFileViewSet(viewsets.ModelViewSet):
    serializer_class = ProjectFileSerializer
    permission_classes = [permissions.IsAuthenticated]
    parser_classes = [MultiPartParser, FormParser]

    def get_queryset(self):
        qs = ProjectFile.objects.select_related('uploaded_by')
        project_id = self.request.query_params.get('project')
        stage_key = self.request.query_params.get('stage_key')
        if project_id:
            qs = qs.filter(project_id=project_id)
        if stage_key:
            qs = qs.filter(stage_key=stage_key)
        return qs

    def create(self, request, *args, **kwargs):
        uploaded_file = request.FILES.get('file')
        if not uploaded_file:
            return Response({'detail': 'No file provided.'}, status=400)

        project_id = request.data.get('project')
        try:
            project = CRMProject.objects.select_related('client').get(id=project_id)
        except CRMProject.DoesNotExist:
            return Response({'detail': 'Project not found.'}, status=404)

        from apps.files.drive_service import upload_file
        try:
            result = upload_file(
                file_bytes=uploaded_file.read(),
                filename=uploaded_file.name,
                mimetype=uploaded_file.content_type or 'application/octet-stream',
                client_name=project.client.name,
                subfolder='Stage Files',
            )
        except Exception:
            logger.exception('Google Drive upload failed for project %s', project_id)
            return Response({'detail': 'Failed to upload to Drive.'}, status=500)

        mime = uploaded_file.content_type or ''
        if mime.startswith('image/'):
            file_type = 'image'
        elif mime.startswith('video/'):
            file_type = 'video'
        else:
            file_type = 'document'

        serializer = self.get_serializer(data={
            'project': project_id,
            'stage_key': request.data.get('stage_key', ''),
            'sub_stage_key': request.data.get('sub_stage_key', ''),
            'drive_file_id': result['drive_file_id'],
            'drive_url': result['drive_url'],
            'filename': uploaded_file.name,
            'file_type': file_type,
        })
        serializer.is_valid(raise_exception=True)
        serializer.save(uploaded_by=request.user)
        return Response(serializer.data, status=201)

    def destroy(self, request, *args, **kwargs):
        if request.user.role != 'admin':
            return Response({'detail': 'Only admin can delete.'}, status=403)
        return super().destroy(request, *args, **kwargs)


class KeyLearningViewSet(viewsets.ModelViewSet):
    serializer_class = KeyLearningSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        qs = KeyLearning.objects.select_related('project', 'created_by')
        project_id = self.request.query_params.get('project')
        if project_id:
            qs = qs.filter(project_id=project_id)
        return qs

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)

    def destroy(self, request, *args, **kwargs):
        if request.user.role != 'admin':
            return Response({'detail': 'Only admin can delete.'}, status=403)
        return super().destroy(request, *args, **kwargs)


class ProjectMilestoneViewSet(viewsets.ModelViewSet):
    serializer_class = ProjectMilestoneSerializer
    permission_classes = [permissions.IsAuthenticated]
    http_method_names = ['get', 'patch', 'head', 'options']

    def get_queryset(self):
        qs = ProjectMilestone.objects.all()
        project_id = self.request.query_params.get('project')
        if project_id:
            qs = qs.filter(project_id=project_id)
        return qs

    def partial_update(self, request, *args, **kwargs):
        instance = self.get_object()
        actual_date = request.data.get('actual_date')
        if actual_date:
            instance.actual_date = actual_date
            instance.refresh_status()
            instance.save(update_fields=['actual_date', 'status'])
        return Response(self.get_serializer(instance).data)


class TaskListViewSet(viewsets.ReadOnlyModelViewSet):
    """Read-only view of all assigned stage tasks across all projects."""
    serializer_class = TaskItemSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        from .models import TaskComment
        return (
            StageCompletion.objects
            .filter(assigned_to__isnull=False)
            .select_related(
                'project', 'project__client',
                'assigned_to', 'assigned_by',
                'last_updated_by',
            )
            .prefetch_related(
                Prefetch(
                    'comments',
                    queryset=TaskComment.objects.select_related('author').order_by('-created_at'),
                    to_attr='prefetched_comments',
                )
            )
            .order_by('-assigned_at')
        )


class ProjectPaymentViewSet(viewsets.ModelViewSet):
    serializer_class = ProjectPaymentSerializer
    permission_classes = [permissions.IsAuthenticated]
    parser_classes = [MultiPartParser, FormParser]

    def get_queryset(self):
        qs = ProjectPayment.objects.select_related(
            'created_by', 'project__client', 'vendor', 'manufacturer', 'settlement'
        )
        project_id = self.request.query_params.get('project')
        vendor_id = self.request.query_params.get('vendor')
        manufacturer_id = self.request.query_params.get('manufacturer')
        date_from = self.request.query_params.get('date_from')
        date_to = self.request.query_params.get('date_to')
        if project_id:
            qs = qs.filter(project_id=project_id)
        qs = qs.prefetch_related('clients')
        if vendor_id:
            qs = qs.filter(vendor_id=vendor_id)
        if manufacturer_id:
            qs = qs.filter(manufacturer_id=manufacturer_id)
        if date_from:
            qs = qs.filter(payment_date__gte=date_from)
        if date_to:
            qs = qs.filter(payment_date__lte=date_to)
        return qs

    def _handle_invoice(self, instance, request):
        invoice_file = request.FILES.get('invoice')
        if not invoice_file:
            return
        from apps.files.drive_service import upload_file
        if instance.project:
            client_name = instance.project.client.name
        elif instance.clients.exists():
            client_name = ', '.join(c.name for c in instance.clients.all())
        else:
            client_name = (instance.vendor or instance.manufacturer).company_name if (instance.vendor or instance.manufacturer) else 'Standalone'
        try:
            result = upload_file(
                file_bytes=invoice_file.read(),
                filename=invoice_file.name,
                mimetype=invoice_file.content_type or 'application/octet-stream',
                client_name=client_name,
                subfolder='Invoices',
            )
            instance.invoice_drive_id = result['drive_file_id']
            instance.invoice_drive_url = result['drive_url']
            instance.invoice_filename = invoice_file.name
            instance.save(update_fields=['invoice_drive_id', 'invoice_drive_url', 'invoice_filename'])
        except Exception:
            logger.exception('Google Drive upload failed for invoice.')
            from rest_framework.exceptions import ValidationError
            raise ValidationError({'invoice': 'Failed to upload to Drive.'})

    @transaction.atomic
    def perform_create(self, serializer):
        instance = serializer.save(created_by=self.request.user)
        self._handle_invoice(instance, self.request)

    @transaction.atomic
    def perform_update(self, serializer):
        instance = serializer.save()
        self._handle_invoice(instance, self.request)

    def destroy(self, request, *args, **kwargs):
        if request.user.role != 'admin':
            return Response({'detail': 'Only admin can delete payments.'}, status=403)
        return super().destroy(request, *args, **kwargs)

    @action(detail=True, methods=['post'])
    def settle(self, request, pk=None):
        payable = self.get_object()
        if payable.direction not in ('payable', 'receivable'):
            return Response({'detail': 'Only payable/receivable entries can be settled.'}, status=400)
        if payable.is_settled:
            return Response({'detail': 'Already settled.'}, status=400)

        new_direction = 'paid' if payable.direction == 'payable' else 'received'
        data = request.data.copy()
        data['direction'] = new_direction
        if payable.project_id:
            data['project'] = str(payable.project_id)
        client_ids = list(payable.clients.values_list('phone_no', flat=True))
        if client_ids:
            if hasattr(data, 'setlist'):
                data.setlist('clients', client_ids)
            else:
                data['clients'] = client_ids

        serializer = ProjectPaymentSerializer(data=data, context={'request': request})
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            new_payment = serializer.save(created_by=request.user)
            if new_payment.amount < payable.amount:
                # Partial payment: keep the entry open for the balance.
                payable.amount -= new_payment.amount
                payable.save(update_fields=['amount'])
            else:
                payable.settlement = new_payment
                payable.save(update_fields=['settlement'])
            self._handle_invoice(new_payment, request)
        return Response(
            ProjectPaymentSerializer(new_payment, context={'request': request}).data,
            status=201,
        )


class StandaloneTaskViewSet(viewsets.ModelViewSet):
    """CRUD for standalone tasks created from the Task Tracker."""
    serializer_class = StandaloneTaskSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        from .models import TaskComment
        return (
            StandaloneTask.objects
            .select_related(
                'project', 'client', 'assigned_to',
                'assigned_by', 'last_updated_by', 'created_by',
            )
            .prefetch_related(
                Prefetch(
                    'comments',
                    queryset=TaskComment.objects.select_related('author').order_by('-created_at'),
                    to_attr='prefetched_comments',
                )
            )
            .order_by('-created_at')
        )

    def perform_create(self, serializer):
        task = serializer.save(
            created_by=self.request.user,
            assigned_by=self.request.user,
            last_updated_by=self.request.user,
        )
        if task.assigned_to:
            send_task_assignment_email(
                task.assigned_to,
                task_title=task.title,
                context_label=task.project.project_no if task.project else (task.client.name if task.client else 'Standalone Task'),
                priority=task.priority,
                planned_closure_date=task.planned_closure_date,
                assigned_by=self.request.user,
            )
        broadcast_task_update(_build_standalone_task_payload(task))

    def perform_update(self, serializer):
        new_status = serializer.validated_data.get('task_status')
        instance = serializer.instance
        previous_assignee_id = instance.assigned_to_id

        # Permission check
        if self.request.user.role != 'admin':
            assignee_user = instance.assigned_to.user if instance.assigned_to else None
            if assignee_user != self.request.user:
                from rest_framework.exceptions import PermissionDenied
                raise PermissionDenied('Only the assigned person or admin can update this task.')

        extra = {'last_updated_by': self.request.user}

        # Auto-set actual_closure_date on first close
        if new_status == 'closed' and not instance.actual_closure_date:
            from datetime import date as _date
            extra['actual_closure_date'] = _date.today()

        task = serializer.save(**extra)
        if task.assigned_to and task.assigned_to_id != previous_assignee_id:
            send_task_assignment_email(
                task.assigned_to,
                task_title=task.title,
                context_label=task.project.project_no if task.project else (task.client.name if task.client else 'Standalone Task'),
                priority=task.priority,
                planned_closure_date=task.planned_closure_date,
                assigned_by=self.request.user,
            )
        broadcast_task_update(_build_standalone_task_payload(task))

    def destroy(self, request, *args, **kwargs):
        if request.user.role != 'admin':
            return Response({'detail': 'Only admin can delete tasks.'}, status=403)
        return super().destroy(request, *args, **kwargs)

    @action(detail=True, methods=['patch'], url_path='update-planned-date')
    def update_planned_date(self, request, pk=None):
        """Update planned_closure_date (admin or assigner only)."""
        instance = self.get_object()
        if request.user.role != 'admin' and instance.assigned_by != request.user:
            return Response(
                {'detail': 'Only admin or the person who assigned this task can change the planned date.'},
                status=403,
            )
        raw = request.data.get('planned_closure_date')
        if raw:
            from datetime import datetime
            try:
                instance.planned_closure_date = datetime.strptime(str(raw), '%Y-%m-%d').date()
            except ValueError:
                return Response({'detail': 'Invalid date format. Use YYYY-MM-DD.'}, status=400)
        else:
            instance.planned_closure_date = None
            
        instance.last_updated_by = request.user
        instance.save(update_fields=['planned_closure_date', 'last_updated_by'])
        broadcast_task_update(_build_standalone_task_payload(instance))
        return Response(StandaloneTaskSerializer(instance).data)


class TaskCommentViewSet(viewsets.ModelViewSet):
    """CRUD for task comments (both stage tasks and standalone tasks)."""
    serializer_class = TaskCommentSerializer
    permission_classes = [permissions.IsAuthenticated]
    http_method_names = ['get', 'post', 'patch', 'delete', 'head', 'options']

    def get_queryset(self):
        qs = TaskComment.objects.select_related('author')
        stage_task_id = self.request.query_params.get('stage_task')
        standalone_task_id = self.request.query_params.get('standalone_task')
        if stage_task_id:
            qs = qs.filter(stage_task_id=stage_task_id)
        if standalone_task_id:
            qs = qs.filter(standalone_task_id=standalone_task_id)
        return qs.order_by('created_at')

    def perform_create(self, serializer):
        comment = serializer.save(author=self.request.user)
        # Touch last_updated_at on the parent task
        self._touch_parent(comment)

    def partial_update(self, request, *args, **kwargs):
        instance = self.get_object()
        if instance.author != request.user and request.user.role != 'admin':
            return Response({'detail': 'You can only edit your own comments.'}, status=403)
        serializer = self.get_serializer(instance, data={'text': request.data.get('text', '')}, partial=True)
        serializer.is_valid(raise_exception=True)
        comment = serializer.save(edited=True)
        self._touch_parent(comment)
        return Response(serializer.data)

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        if request.user.role != 'admin':
            return Response({'detail': 'Only admin can delete comments.'}, status=403)
        # Capture parent IDs before deleting so we can broadcast after
        stage_task_id = instance.stage_task_id
        standalone_task_id = instance.standalone_task_id
        response = super().destroy(request, *args, **kwargs)
        # Broadcast updated parent task (comment is now gone)
        if stage_task_id:
            try:
                sc = StageCompletion.objects.select_related(
                    'project__client', 'assigned_to', 'last_updated_by'
                ).prefetch_related('comments__author').get(pk=stage_task_id)
                broadcast_task_update(_build_stage_task_payload(sc, sc.project))
            except StageCompletion.DoesNotExist:
                pass
        elif standalone_task_id:
            try:
                task = StandaloneTask.objects.get(pk=standalone_task_id)
                broadcast_task_update(_build_standalone_task_payload(task))
            except StandaloneTask.DoesNotExist:
                pass
        return response

    def _touch_parent(self, comment):
        now = timezone.now()
        if comment.stage_task_id:
            StageCompletion.objects.filter(id=comment.stage_task_id).update(
                last_updated_at=now,
                last_updated_by=comment.author,
            )
            # Broadcast updated stage task
            try:
                sc = StageCompletion.objects.select_related(
                    'project__client', 'assigned_to', 'last_updated_by'
                ).prefetch_related('comments__author').get(pk=comment.stage_task_id)
                broadcast_task_update(_build_stage_task_payload(sc, sc.project))
            except StageCompletion.DoesNotExist:
                pass
        elif comment.standalone_task_id:
            # auto_now=True doesn't fire on .update() — set last_updated_at explicitly
            StandaloneTask.objects.filter(id=comment.standalone_task_id).update(
                last_updated_at=now,
                last_updated_by=comment.author,
            )
            # Broadcast updated standalone task
            try:
                task = StandaloneTask.objects.get(pk=comment.standalone_task_id)
                broadcast_task_update(_build_standalone_task_payload(task))
            except StandaloneTask.DoesNotExist:
                pass


class ResampleNoteViewSet(viewsets.ModelViewSet):
    """Edit (author) or delete (admin) resample cycle reasons."""
    serializer_class = ResampleNoteSerializer
    permission_classes = [permissions.IsAuthenticated]
    http_method_names = ['get', 'patch', 'delete', 'head', 'options']

    def get_queryset(self):
        qs = ResampleNote.objects.select_related('author')
        project_id = self.request.query_params.get('project')
        if project_id:
            qs = qs.filter(project_id=project_id)
        return qs

    def partial_update(self, request, *args, **kwargs):
        instance = self.get_object()
        if instance.author != request.user and request.user.role != 'admin':
            return Response({'detail': 'You can only edit your own resample notes.'}, status=403)
        serializer = self.get_serializer(instance, data={'reason': request.data.get('reason', '')}, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)

    def destroy(self, request, *args, **kwargs):
        if request.user.role != 'admin':
            return Response({'detail': 'Only admin can delete resample notes.'}, status=403)
        return super().destroy(request, *args, **kwargs)
