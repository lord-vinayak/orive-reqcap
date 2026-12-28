"""Fill a costing row's product-sheet columns from the requirement's own product rows.

A costing item (catalogue item or typed row) has no link to a product row, so the
extra product-sheet columns (packaging notes, planned MRP, benchmark, colour and
fragrance details) would always be blank. We match the costing row to the product
row with the same body part, category and sub-category and use its values — only
where the costing row has no value of its own.
"""

# costing field -> product field
PRODUCT_FIELD_MAP = {
    'packaging_notes': 'packaging_notes',
    'planned_mrp': 'planned_mrp',
    'specific_ingredients': 'specific_ingredient',
    'benchmark_product': 'benchmark_product',
    'color_details': 'color_details',
    'fragrance_details': 'fragrance_details',
}


def _norm(v):
    return str(v or '').strip().lower()


def product_fill(item, merged):
    """Return {costing_field: value} taken from the matching product row, or {}."""
    requirement = item.proposal.requirement
    key = (_norm(merged.get('body_part')), _norm(merged.get('product_type')), _norm(merged.get('sub_product_type')))
    for p in requirement.products.all():
        if (_norm(p.body_part), _norm(p.category), _norm(p.sub_category)) == key:
            out = {}
            for dest, src in PRODUCT_FIELD_MAP.items():
                val = getattr(p, src, None)
                if val is None or val == '':
                    continue
                out[dest] = str(val) if hasattr(val, 'as_tuple') else val
            return out
    return {}
