"""Read-only project timeline, assembled from dates that are already stored."""
import re

from django.utils import timezone

# Stage ticks that count as major events. The date is when the box was ticked.
MAJOR_STAGES = {
    'sample_invoice_shared': 'Sample invoice shared',
    'sample_booked': 'Sample booked',
    'sample_approved': 'Sample approved',
    'design_approved_client': 'Design approved by client',
    'pkg_ordered': 'Packaging ordered',
    'pkg_dispatched': 'Packaging dispatched',
    'pkg_evaluated': 'Packaging received and checked',
    'production_initiated': 'Production started',
    'production_completed': 'Production completed',
    'batch_passed': 'Batch testing passed',
    'shipment_booked': 'Shipment booked',
    'shipment_in_transit': 'Shipment in transit',
    # One record is shared by the sample stage and the order stage.
    'shipment_delivered': 'Shipment delivered (sample or order)',
}


def build_timeline(project):
    events = []

    def add(when, label, detail=''):
        if when is None:
            return
        if hasattr(when, 'hour'):
            when = timezone.localdate(when)
        events.append({'date': when.isoformat(), 'label': label, 'detail': detail})

    add(project.created_at, 'Project created', project.project_no)

    # The linked requirement, else every requirement of the client (marked as such).
    linked = project.source_requirement
    requirements = [linked] if linked else list(project.client.requirements.all())
    scope = '' if linked else 'client level'
    for requirement in requirements:
        add(requirement.created_at, 'Requirement captured', scope)
        for proposal in requirement.proposals.all():
            add(proposal.created_at, 'Client costing created', scope)
            for email in proposal.sent_emails.all():
                add(email.sent_at, 'Client costing emailed', scope)

    for invoice in project.invoices.all():
        add(invoice.date, invoice.get_invoice_type_display(), invoice.invoice_number)

    for payment in project.payments.filter(direction__in=['received', 'paid']):
        label = 'Payment received' if payment.direction == 'received' else 'Payment made'
        add(payment.payment_date, label,
            f'₹{payment.amount:,.0f} · {payment.sub_type.replace("_", " ")}')

    order = list(MAJOR_STAGES)
    ticked = []
    for stage in project.stage_completions.filter(is_complete=True):
        cycle = re.search(r'_c(\d+)$', stage.stage_key)
        key = stage.stage_key[:cycle.start()] if cycle else stage.stage_key
        if key in MAJOR_STAGES:
            note = f'resample cycle {cycle.group(1)}' if cycle else ''
            ticked.append((order.index(key), stage.completed_at, MAJOR_STAGES[key], note))
    for _, when, label, note in sorted(ticked, key=lambda t: t[0]):
        add(when, label, note)

    # Stable sort: events on the same day keep the order they were added in.
    return sorted(events, key=lambda e: e['date'])
