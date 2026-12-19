from rest_framework import serializers
from .models import SampleTrackerRecord, SampleTrackerFile


class SampleTrackerRecordSerializer(serializers.ModelSerializer):
    # How many documents and images are attached; the screen requires at least one of each.
    file_count = serializers.SerializerMethodField()
    image_count = serializers.SerializerMethodField()
    # Sr No: position among original rows, oldest first. Resampled rows have none.
    serial = serializers.SerializerMethodField()

    def get_serial(self, obj):
        # Worked out once per request over every row; looked up again only if the row is new.
        serials = self.context.setdefault('serials', {})
        if obj.pk not in serials:
            ids = (SampleTrackerRecord.objects.filter(resample_of__isnull=True)
                   .order_by('created_at', 'id').values_list('id', flat=True))
            serials.clear()
            serials.update({pk: n for n, pk in enumerate(ids, start=1)})
        return serials.get(obj.pk)

    def get_file_count(self, obj):
        n = getattr(obj, 'file_count', None)
        return n if n is not None else obj.files.filter(kind='file').count()

    def get_image_count(self, obj):
        n = getattr(obj, 'image_count', None)
        return n if n is not None else obj.files.filter(kind='image').count()

    class Meta:
        model = SampleTrackerRecord
        fields = [
            'id', 'date', 'client_name', 'product_type', 'product_details',
            'sample_attempt_count', 'sample_no', 'sample_approved', 'no_of_samples', 'feedback',
            'sample_batch_code', 'sample_status', 'manufacturer', 'formulation_poc',
            'serial', 'resample_of', 'file_count', 'image_count', 'created_at', 'updated_at',
        ]
        read_only_fields = ['id', 'sample_batch_code', 'resample_of', 'created_at', 'updated_at']


class SampleTrackerFileSerializer(serializers.ModelSerializer):
    uploaded_by_name = serializers.CharField(source='uploaded_by.name', read_only=True)
    # True when the file is stored on this server (download through the app), False for old Drive links.
    is_local = serializers.SerializerMethodField()

    def get_is_local(self, obj):
        return bool(obj.file)

    class Meta:
        model = SampleTrackerFile
        fields = [
            'id', 'sample_tracker_record', 'drive_file_id', 'drive_url',
            'filename', 'kind', 'is_local', 'uploaded_by', 'uploaded_by_name', 'uploaded_at',
        ]
        read_only_fields = ['id', 'drive_file_id', 'drive_url', 'uploaded_by', 'uploaded_at']
