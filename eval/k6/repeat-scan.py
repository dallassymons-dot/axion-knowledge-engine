"""Create four byte-equivalent fictional scanned pages for the OCR reuse benchmark."""
import sys
from reportlab.pdfgen import canvas

pdf = canvas.Canvas(sys.argv[1], pagesize=(595, 430), invariant=True)
for _ in range(4):
    pdf.drawImage("eval/fixtures/k5/plate.png", 0, 18, 595, 383)
    pdf.showPage()
pdf.save()
