"""Filling tracker rows from client requirements and CRM projects."""
from datetime import timedelta

from django.db import transaction
from django.utils import timezone

from apps.requirements_app.models import Requirement
from .models import SampleTrackerRecord, batch_code, next_batch_number


def stamp_in_order(records):
    """Rows saved in one bulk insert can get the same timestamp. Space them a microsecond apart
    so they keep the order they were created in (the batch code follows that order)."""
    if not records:
        return records
    first = records[0].created_at
    for i, record in enumerate(records):
        record.created_at = first + timedelta(microseconds=i)
    SampleTrackerRecord.objects.bulk_update(records, ['created_at'])
    return records


def create_rows(records):
    """Bulk-create rows, giving them batch codes in order (bulk_create skips save())."""
    for number, record in enumerate(records, start=next_batch_number()):
        record.sample_batch_code = batch_code(number)
    return stamp_in_order(SampleTrackerRecord.objects.bulk_create(records))


def resamplable_rows(project):
    """The newest row of each sample booked for this project."""
    latest = {}
    for row in SampleTrackerRecord.objects.filter(source_project=project).order_by('created_at', 'id'):
        latest[row.resample_of_id or row.id] = row
    return list(latest.values())


@transaction.atomic
def add_resample_rows(project, user, row_ids, reason, sample_feedback=None):
    """Add a row under each chosen sample.

    sample_feedback maps a sample's row id to the feedback typed for it; that is added to the old row's
    feedback. A sample with none typed gets the overall reason instead, but only if it has no feedback yet.
    """
    sample_feedback = sample_feedback or {}
    rows = []
    for previous in resamplable_rows(project):
        if str(previous.id) not in row_ids:
            continue
        root_id = previous.resample_of_id or previous.id
        version = previous.sample_attempt_count or (
            1 + SampleTrackerRecord.objects.filter(resample_of_id=root_id).count()
        )
        typed = str(sample_feedback.get(str(previous.id)) or '').strip()
        if typed:
            previous.feedback = f'{previous.feedback}\n{typed}' if previous.feedback else typed
            previous.save(update_fields=['feedback', 'updated_at'])
        elif not previous.feedback:
            previous.feedback = reason
            previous.save(update_fields=['feedback', 'updated_at'])
        rows.append(SampleTrackerRecord(
            date=timezone.localdate(),
            client_name=previous.client_name,
            product_type=previous.product_type,
            product_details=previous.product_details,
            manufacturer=previous.manufacturer,
            formulation_poc=previous.formulation_poc,
            no_of_samples=previous.no_of_samples,
            sample_attempt_count=version + 1,
            sample_status='pending',
            source_project=project,
            source_product=previous.source_product,
            resample_of_id=root_id,
            created_by=user,
        ))
    return create_rows(rows)


def product_summary(product):
    """(product_type, product_details) text for one RequirementProduct row."""
    product_type = product.sub_category or product.category
    parts = [
        product.body_part,
        product.category if product.category != product_type else '',
        ', '.join(product.key_benefits or []),
        product.size,
        product.packaging_type,
    ]
    for label, flag, details in (
        ('color', product.has_color, product.color_details),
        ('fragrance', product.has_fragrance, product.fragrance_details),
    ):
        if flag is not None:
            parts.append(f'{label}: {details or "yes"}' if flag else f'no {label}')
    if product.specific_ingredient:
        parts.append(f'ingredient: {product.specific_ingredient}')
    if product.benchmark_product:
        parts.append(f'benchmark: {product.benchmark_product}')
    if product.planned_mrp is not None:
        parts.append(f'MRP: {product.planned_mrp}')
    return product_type, ', '.join(p for p in parts if p)


def filled_products(requirement):
    """Product rows that actually describe a product (skips blank rows)."""
    return [
        p for p in requirement.products.all()
        if p.body_part or p.category or p.sub_category
    ]


def _requirement_for(project):
    """The project's linked requirement, else the client's latest one with products."""
    if project.source_requirement and filled_products(project.source_requirement):
        return project.source_requirement
    for requirement in Requirement.objects.filter(client=project.client).order_by('-updated_at'):
        if filled_products(requirement):
            return requirement
    return None


def bookable_products(project):
    """Products that booking this project's sample would add. Empty once rows exist."""
    if SampleTrackerRecord.objects.filter(source_project=project).exists():
        return []
    requirement = _requirement_for(project)
    return filled_products(requirement) if requirement else []


@transaction.atomic
def add_rows_for_project(project, user, product_ids=None):
    """Create tracker rows when a project's sample is booked. Runs once per project.

    product_ids limits the rows to the chosen products; None adds all of them.
    """
    if SampleTrackerRecord.objects.filter(source_project=project).exists():
        return []

    products = bookable_products(project)
    if product_ids is not None:
        products = [p for p in products if str(p.id) in product_ids]
    manufacturers = list(project.manufacturers.all())

    rows = []
    for product in products or [None]:
        product_type, product_details = product_summary(product) if product else ('', '')
        rows.append(SampleTrackerRecord(
            date=project.sample_booked_date or timezone.localdate(),
            client_name=project.client.name,
            product_type=product_type,
            product_details=product_details,
            formulation_poc=project.formulation_poc.name if project.formulation_poc else '',
            manufacturer=manufacturers[0].company_name if len(manufacturers) == 1 else '',
            sample_status='pending',
            source_project=project,
            source_product=product,
            created_by=user,
        ))
    return create_rows(rows)
