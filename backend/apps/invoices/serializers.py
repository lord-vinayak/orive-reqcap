from decimal import Decimal, InvalidOperation

from rest_framework import serializers
from .models import Invoice, BillingInfo


class InvoiceSerializer(serializers.ModelSerializer):
    created_by_name = serializers.SerializerMethodField()
    invoice_type_label = serializers.CharField(source='get_invoice_type_display', read_only=True)

    class Meta:
        model = Invoice
        fields = [
            'id', 'project', 'status', 'invoice_type', 'invoice_type_label',
            'invoice_number', 'date', 'comment',
            'client_name', 'company_name', 'client_gstin',
            'billing_address', 'shipping_address', 'eway_bill_no',
            'dispatch_from_name', 'dispatch_from_gstin', 'dispatch_from_address',
            'sgst_rate', 'cgst_rate', 'igst_rate',
            'shipping_cost', 'advance_rate', 'advance_received', 'processing_charge_rate', 'discount',
            'items',
            'drive_file_id', 'drive_url',
            'created_by_name', 'created_at',
        ]
        read_only_fields = ['id', 'drive_file_id', 'drive_url', 'created_by_name', 'created_at']

    def get_created_by_name(self, obj):
        return getattr(obj.created_by, 'name', None) or getattr(obj.created_by, 'email', None)

    def validate_items(self, value):
        if not isinstance(value, list):
            raise serializers.ValidationError('items must be a list.')
        is_draft = self.initial_data.get('status', getattr(self.instance, 'status', None)) == 'draft'
        if not is_draft and len(value) == 0:
            raise serializers.ValidationError('items must be a non-empty list.')
        for idx, item in enumerate(value, start=1):
            if not isinstance(item, dict):
                raise serializers.ValidationError(f'Item {idx} must be an object.')
            for field in ('rate_per_item', 'qty', 'payable'):
                raw = item.get(field)
                if raw is None or raw == '':
                    continue
                try:
                    Decimal(str(raw))
                except (InvalidOperation, ValueError, TypeError):
                    raise serializers.ValidationError(f"Item {idx}: '{field}' must be a number, got {raw!r}.")
        return value


class BillingInfoSerializer(serializers.ModelSerializer):
    class Meta:
        model = BillingInfo
        fields = [
            'id', 'project',
            'client_name', 'company_name', 'client_gstin', 'billing_address',
            'phone_no', 'email', 'shipping_address',
            'dispatch_from_name', 'dispatch_from_gstin', 'dispatch_from_address',
            'services', 'products',
            'created_at', 'updated_at',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']
