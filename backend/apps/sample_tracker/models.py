import re
import uuid

from django.db import models
from django.conf import settings


def next_batch_number():
    """One more than the highest batch code in the table."""
    codes = SampleTrackerRecord.objects.values_list('sample_batch_code', flat=True)
    matches = (re.fullmatch(r'SSBC-(\d+)', code) for code in codes)
    return max((int(m.group(1)) for m in matches if m), default=0) + 1


def batch_code(number):
    return f'SSBC-{number:03d}'


class SampleTrackerRecord(models.Model):
    """Sample tracking log row. Typed by hand, or created when a CRM project's sample is booked. No field is mandatory."""
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    date = models.DateField(null=True, blank=True)
    client_name = models.TextField(blank=True, default='')
    product_type = models.TextField(blank=True, default='')
    product_details = models.TextField(blank=True, default='')
    sample_attempt_count = models.PositiveIntegerField(null=True, blank=True, verbose_name='Sample Attempt Count')
    sample_no = models.TextField(blank=True, default='', verbose_name='Sample No')
    sample_approved = models.TextField(blank=True, default='', verbose_name='Sample Approved')
    no_of_samples = models.PositiveIntegerField(null=True, blank=True, verbose_name='No of Samples')
    sample_batch_code = models.TextField(blank=True, default='', verbose_name='Sample Batch Code')
    sample_status = models.CharField(
        max_length=20, blank=True, default='',
        choices=[('pending', 'Pending'), ('shipped', 'Shipped'), ('user_testing', 'User Testing')],
    )
    manufacturer = models.TextField(blank=True, default='')
    formulation_poc = models.TextField(blank=True, default='', verbose_name='Formulation POC')
    feedback = models.TextField(blank=True, default='')
    # Set only on rows created from a project; used to avoid creating them twice.
    source_project = models.ForeignKey(
        'crm_projects.CRMProject', on_delete=models.SET_NULL, null=True, blank=True,
        related_name='sample_tracker_records',
    )
    source_product = models.ForeignKey(
        'requirements_app.RequirementProduct', on_delete=models.SET_NULL, null=True, blank=True,
        related_name='sample_tracker_records',
    )
    # For a resampled row: the original row it is listed under.
    resample_of = models.ForeignKey(
        'self', on_delete=models.SET_NULL, null=True, blank=True, related_name='resamples',
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True,
        related_name='sample_tracker_records_created',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['client_name']),
            models.Index(fields=['sample_no']),
        ]

    def save(self, *args, **kwargs):
        # The batch code is given once, when the row is created, and never changes.
        if self._state.adding and not self.sample_batch_code:
            self.sample_batch_code = batch_code(next_batch_number())
        super().save(*args, **kwargs)

    def __str__(self):
        return f'{self.client_name} | {self.sample_no}'


class SampleTrackerFile(models.Model):
    """A sample image or formula document attached to a sample tracker row (stored on Google Drive)."""
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    sample_tracker_record = models.ForeignKey(
        SampleTrackerRecord, on_delete=models.CASCADE, related_name='files',
    )
    # 'file' is the document cell, 'image' is the image cell. Older attachments are all 'file'.
    kind = models.CharField(max_length=10, choices=[('file', 'File'), ('image', 'Image')], default='file')
    # New attachments are stored on the server (media folder). The Drive fields are only filled
    # on attachments uploaded before that change.
    file = models.FileField(upload_to='sample_tracker/%Y/%m/', blank=True)
    drive_file_id = models.CharField(max_length=255, blank=True, default='')
    drive_url = models.URLField(blank=True, default='')
    filename = models.CharField(max_length=255)
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True,
        related_name='sample_tracker_files_uploaded',
    )
    uploaded_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-uploaded_at']

    def __str__(self):
        return self.filename
