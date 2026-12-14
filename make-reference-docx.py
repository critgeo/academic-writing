from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.oxml import OxmlElement
d=Document('/tmp/ref-default.docx')
S={s.name:s for s in d.styles}
def get(n): return S.get(n)
def font(s, size=12, bold=None, italic=None):
    f=s.font; f.name='Times New Roman'; f.size=Pt(size); f.color.rgb=RGBColor(0,0,0)
    if bold is not None: f.bold=bold
    if italic is not None: f.italic=italic
    rpr=s.element.get_or_add_rPr(); rf=rpr.find(qn('w:rFonts'))
    for a in ('w:ascii','w:hAnsi','w:cs','w:eastAsia'): rf.set(qn(a),'Times New Roman')
    for a in ('w:asciiTheme','w:hAnsiTheme','w:cstheme','w:eastAsiaTheme'):
        if rf.get(qn(a)) is not None: del rf.attrib[qn(a)]
def para(n, line=2.0, first=None, left=None, hanging=None, before=0, after=0, align=None):
    s=get(n)
    if not s: return
    pf=s.paragraph_format; pf.line_spacing=line; pf.space_before=Pt(before); pf.space_after=Pt(after)
    if first is not None: pf.first_line_indent=first
    if left is not None: pf.left_indent=left
    if hanging is not None: pf.left_indent=hanging; pf.first_line_indent=-hanging
    if align is not None: pf.alignment=align
font(get('Normal')); para('Normal')
font(get('Body Text')); para('Body Text', first=Cm(1.27))
para('First Paragraph', first=Cm(0)); para('Compact')
for n,b,i,before in [('Heading 1',True,False,24),('Heading 2',True,True,12),('Heading 3',False,True,12),('Heading 4',False,True,12)]:
    s=get(n); font(s,12,b,i); para(n,before=before); s.paragraph_format.keep_with_next=True
font(get('Title'),14,True,False); para('Title',align=WD_ALIGN_PARAGRAPH.CENTER,after=12)
for n in ('Subtitle','Author','Date'): font(get(n),12,False,False); para(n,align=WD_ALIGN_PARAGRAPH.CENTER)
font(get('Abstract'),12); para('Abstract',line=1.5,left=Cm(1.27))
s=get('Block Text'); font(s,12); para('Block Text',line=1.0,left=Cm(1.27),before=6,after=12); s.paragraph_format.right_indent=Cm(1.27)
font(get('Footnote Text'),10); para('Footnote Text',line=1.0,after=3)
font(get('Bibliography'),12); para('Bibliography',hanging=Cm(1.27))
for n in ('Caption','Image Caption','Table Caption'): font(get(n),10,False,True); para(n,line=1.0,align=WD_ALIGN_PARAGRAPH.CENTER,after=12)
sec=d.sections[0]
sec.page_width=Cm(21); sec.page_height=Cm(29.7)
for m in ('left_margin','right_margin','top_margin','bottom_margin'): setattr(sec,m,Cm(2.54))
fp=sec.footer.paragraphs[0] if sec.footer.paragraphs else sec.footer.add_paragraph()
fp.alignment=WD_ALIGN_PARAGRAPH.CENTER
r=fp.add_run()
for tag,attr in (('w:fldChar','begin'),('w:instrText',None),('w:fldChar','end')):
    e=OxmlElement(tag)
    if attr: e.set(qn('w:fldCharType'),attr)
    else: e.set(qn('xml:space'),'preserve'); e.text=' PAGE '
    r._r.append(e)
r.font.name='Times New Roman'; r.font.size=Pt(10)
d.save('reference.docx'); print('ok')
