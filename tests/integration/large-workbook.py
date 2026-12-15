"""Expand the fictional spreadsheet and pad the ZIP to the exact transfer boundary."""
import sys
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile

original, output = map(Path, sys.argv[1:])
sheet = "xl/worksheets/sheet1.xml"
with ZipFile(original) as workbook:
    entries = {name: workbook.read(name) for name in workbook.namelist()}
head = b'<row r="1"><c r="A1" t="inlineStr"><is><t>Product Code</t></is></c><c r="B1" t="inlineStr"><is><t>Price</t></is></c></row>'
rows = [
    f'<row r="{i}"><c r="A{i}" t="inlineStr"><is><t>AX-{i:04d}</t></is></c><c r="B{i}"><v>104.25</v></c></row>'.encode()
    for i in range(2, 238)
]
entries[sheet] = b"<worksheet><sheetData>" + head + b"".join(rows) + b"</sheetData></worksheet>"

def write(padding):
    with ZipFile(output, "w", ZIP_STORED) as workbook:
        for name, content in entries.items():
            workbook.writestr(name, content)
        workbook.writestr("fixture/padding.bin", bytes(padding))

write(0)
limit = 20 * 1024 * 1024
write(limit - output.stat().st_size)
assert output.stat().st_size == limit
