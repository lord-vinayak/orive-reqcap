"""openpyxl builder for Skinovation invoices.

Same content as the PDF: column specs and totals come from pdf_export, so the two
cannot disagree.  Values are plain numbers, not formulas.
Entry point: build_invoice_xlsx(invoice) -> bytes.
"""
import io
from decimal import Decimal, InvalidOperation

from openpyxl import Workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from . import pdf_export as pdf

XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

MONEY_FORMAT = '"₹" #,##0.00'
_BOLD = Font(bold=True)
_TITLE = Font(bold=True, size=14, color='B8860B')
_HEAD_FILL = PatternFill('solid', fgColor='FFF3CD')
_THIN = Side(style='thin', color='CCCCCC')
_BORDER = Border(left=_THIN, right=_THIN, top=_THIN, bottom=_THIN)
_WRAP = Alignment(wrap_text=True, vertical='top')

_TEXT_KEYS = {'item_name', 'batch_no', 'exp_date', 'hsn'}


def _money(value):
    return float(pdf._d(value).quantize(Decimal('0.01')))


def _number_or_text(value):
    try:
        number = Decimal(str(value))
    except InvalidOperation:
        return str(value)
    return float(number) if number.is_finite() else str(value)


def _item_value(item, key):
    """Return (value, is_money) for one line-item cell."""
    if key == '_amount':
        return _money(pdf._d(item.get('rate_per_item', 0)) * pdf._d(item.get('qty', 0))), True
    if key == '_payable':
        payable = item.get('payable')
        if payable is None or payable == '':
            payable = pdf._d(item.get('rate_per_item', 0)) * pdf._d(item.get('qty', 0))
        return _money(payable), True
    value = item.get(key, '')
    if value is None or value == '':
        return ('' if key in _TEXT_KEYS or key in pdf._BLANK_WHEN_MISSING else 0), False
    if key == 'rate_per_item':
        return _money(value), True
    if key in _TEXT_KEYS:
        return str(value), False
    return _number_or_text(value), False


class _Sheet:
    """Writes the invoice top to bottom, keeping track of the current row."""

    def __init__(self, ws, ncols):
        self.ws = ws
        self.ncols = ncols
        self.row = 1

    def put(self, col, value, money=False, bold=False, fill=False, border=False):
        cell = self.ws.cell(row=self.row, column=col)
        if isinstance(value, str):
            cell.value = ILLEGAL_CHARACTERS_RE.sub('', value)
            cell.data_type = 's'  # user text starting with "=" must not become a formula
            cell.alignment = _WRAP
        else:
            cell.value = value
        if money:
            cell.number_format = MONEY_FORMAT
        if bold:
            cell.font = _BOLD
        if fill:
            cell.fill = _HEAD_FILL
        if border:
            cell.border = _BORDER
        return cell

    def merge(self, first, last):
        if last > first:
            self.ws.merge_cells(start_row=self.row, start_column=first, end_row=self.row, end_column=last)

    def line(self, text, font=None, height=None):
        """A single piece of text across the full width."""
        cell = self.put(1, text)
        if font:
            cell.font = font
        if height:
            self.ws.row_dimensions[self.row].height = height
        self.merge(1, self.ncols)
        self.row += 1

    def field(self, label, value):
        self.put(1, label, bold=True)
        self.put(2, value)
        self.merge(2, self.ncols)
        if len(value) > 80 or '\n' in value:
            self.ws.row_dimensions[self.row].height = 30
        self.row += 1

    def blank(self):
        self.row += 1

    def table(self, items, specs):
        for col, (label, _, _) in enumerate(specs, start=1):
            self.put(col, label, bold=True, fill=True, border=True)
        self.row += 1
        for item in items:
            for col, (_, key, _) in enumerate(specs, start=1):
                value, is_money = _item_value(item, key)
                self.put(col, value, money=is_money, border=True)
            self.row += 1

    def total(self, label, amount, rate='', bold=False):
        value = _money(amount)
        if label == 'Discount':
            value = -value
        self.put(1, label, bold=True, border=True)
        self.merge(1, self.ncols - 2)
        self.put(self.ncols - 1, rate, border=True)
        self.put(self.ncols, value, money=True, bold=bold, border=True)
        self.row += 1


def _header(sheet, invoice):
    sheet.line(pdf.COMPANY_NAME, font=_TITLE)
    sheet.line(pdf.COMPANY_GSTIN)
    sheet.line(pdf.COMPANY_ADDR, height=30)
    sheet.line(pdf.BANK_DETAILS, height=30)
    sheet.line(f'{pdf.UDYAM}    Payment Link: {pdf.PAYMENT_LINK}', font=_BOLD)
    sheet.blank()

    d = invoice.date
    sheet.field('Invoice #', invoice.invoice_number)
    sheet.field('Date', f'{d.day}-{d.month}-{d.year}')
    sheet.blank()

    sheet.field('Client', invoice.client_name or '')
    sheet.field('Company', invoice.company_name or '')
    sheet.field('GSTIN', invoice.client_gstin or '')
    sheet.field('Billing Address', invoice.billing_address or '')
    if invoice.invoice_type not in ('printing', 'monocarton'):
        sheet.field('Shipping Address', invoice.shipping_address or '')
    if invoice.invoice_type == 'final':
        dispatch = [
            invoice.dispatch_from_name,
            f'GSTIN: {invoice.dispatch_from_gstin}' if invoice.dispatch_from_gstin else '',
            invoice.dispatch_from_address,
        ]
        sheet.field('Issued By', f'{pdf.COMPANY_NAME}. {pdf.COMPANY_ADDR}')
        sheet.field('Dispatch From', ' | '.join(p for p in dispatch if p))
    if invoice.invoice_type != 'product_batch':
        sheet.field('Eway Bill No', invoice.eway_bill_no or '')
    sheet.blank()


def build_invoice_xlsx(invoice) -> bytes:
    specs = pdf.COLUMN_SPECS[invoice.invoice_type]
    wb = Workbook()
    ws = wb.active
    ws.title = 'Invoice'
    ws.page_setup.orientation = 'landscape'
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    for col in range(1, len(specs) + 1):
        ws.column_dimensions[get_column_letter(col)].width = 44 if col == 1 else 16

    sheet = _Sheet(ws, len(specs))
    _header(sheet, invoice)

    if invoice.invoice_type in ('product_batch', 'final'):
        products, services, product_total, services_total = pdf.product_services(invoice)
        sheet.line('Product Details', font=_BOLD)
        sheet.table(products, specs)
        sheet.total('Product Total', product_total, bold=True)
        sheet.blank()
        sheet.line('Services', font=_BOLD)
        sheet.table(services, pdf.SERVICES_COLUMN_SPEC)
        sheet.total('Services Total', services_total, bold=True)
        sheet.blank()
        summary = pdf.advance_summary if invoice.invoice_type == 'product_batch' else pdf.final_summary
        rows = summary(invoice, product_total, services_total)
    else:
        sheet.table(invoice.items or [], specs)
        sheet.blank()
        rows = pdf.simple_summary(invoice)

    for label, amount, rate, bold in rows:
        sheet.total(label, amount, rate, bold)

    if invoice.invoice_type == 'product_batch':
        sheet.blank()
        sheet.line(pdf.ADVANCE_NOTE, font=_BOLD, height=30)

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
