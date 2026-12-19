from django.db import migrations


def save_codes(apps, schema_editor):
    """Store the code each existing row is already showing: its position, oldest first."""
    Record = apps.get_model('sample_tracker', 'SampleTrackerRecord')
    rows = list(Record.objects.order_by('created_at', 'id'))
    for number, row in enumerate(rows, start=1):
        row.sample_batch_code = f'SSBC-{number:03d}'
    Record.objects.bulk_update(rows, ['sample_batch_code'], batch_size=500)


class Migration(migrations.Migration):
    dependencies = [('sample_tracker', '0009_sampletrackerrecord_resample_of')]
    operations = [migrations.RunPython(save_codes, migrations.RunPython.noop)]
