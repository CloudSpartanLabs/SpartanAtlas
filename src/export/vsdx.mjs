// Microsoft Visio export: a real .vsdx drawing (an Open Packaging Conventions ZIP
// with Visio's XML parts) written with Node built-ins only. It shows the same
// pages as the draw.io export, laid out by src/export/diagram-scene.mjs.
//
// What is in the file:
//   - one Visio page per scene page (overview, network topology, one per group;
//     large groups are split, see MAX_SHAPES_PER_PAGE in diagram-scene.mjs);
//   - a 2-D shape per group, network, subnet and resource, labelled with its name
//     and type; containers are marked as Visio containers (User.msvStructureType);
//   - a 1-D connector per link, labelled with the relationship and glued to both
//     shapes with <Connect> elements;
//   - shape data (the Property section) on every resource: resource ID, type,
//     region, group and more.
// No masters, stencils, themes, macros, images or hyperlinks are written.
//
// Format references (read, no code used): Microsoft Learn "Introduction to the
// Visio file format (.vsdx)" and the Visio XML schema reference, and [MS-VSDX].
//
// Safety: every text passes through redact() in the scene and is XML-escaped here;
// entry names in the package are fixed (page1.xml, page2.xml, ...), never taken
// from a resource name.

import { zipSync } from '../util/zip-write.mjs';
import { buildScene, escXml, cleanText } from './diagram-scene.mjs';

const NS_MAIN = 'http://schemas.microsoft.com/office/visio/2012/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const REL = {
  document: 'http://schemas.microsoft.com/visio/2010/relationships/document',
  pages: 'http://schemas.microsoft.com/visio/2010/relationships/pages',
  page: 'http://schemas.microsoft.com/visio/2010/relationships/page',
  windows: 'http://schemas.microsoft.com/visio/2010/relationships/windows',
  core: 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties',
  app: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties',
};
const TYPE = {
  document: 'application/vnd.ms-visio.drawing.main+xml',
  pages: 'application/vnd.ms-visio.pages+xml',
  page: 'application/vnd.ms-visio.page+xml',
  windows: 'application/vnd.ms-visio.windows+xml',
  core: 'application/vnd.openxmlformats-package.core-properties+xml',
  app: 'application/vnd.openxmlformats-officedocument.extended-properties+xml',
  rels: 'application/vnd.openxmlformats-package.relationships+xml',
};
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const PX_PER_INCH = 96;
const PT = 1 / 72; // one point, in inches
/** A number as Visio writes it: plain decimal, at most six places, never exponent form. */
const num = (n) => {
  const v = Math.round(Number(n) * 1e6) / 1e6;
  return Number.isFinite(v) ? String(Object.is(v, -0) ? 0 : v) : '0';
};
const inch = (px) => px / PX_PER_INCH;
const cell = (name, value, extra = '') => `<Cell N="${name}" V="${escXml(value)}"${extra}/>`;
const ncell = (name, value, formula) => `<Cell N="${name}" V="${num(value)}"${formula ? ` F="${escXml(formula)}"` : ''}/>`;
/** Visio names are limited in length; ours are for people, the ID is what links shapes. */
const shapeName = (text, id) => `${cleanText(text).replace(/[\n\t]+/g, ' ').replace(/[!.[\]]/g, ' ').trim().slice(0, 60) || 'Shape'}.${id}`;

/** Row names in the Property and User sections: letters, digits and underscores, not starting with a digit. */
const rowName = (key) => {
  const n = String(key).replace(/[^A-Za-z0-9_]/g, '_');
  return /^[A-Za-z_]/.test(n) ? n : `_${n}`;
};

function propertySection(data) {
  if (!data?.length) return '';
  const used = new Set();
  const rows = data.map((d, i) => {
    let name = rowName(d.key);
    while (used.has(name.toLowerCase())) name = `${name}_${i}`;
    used.add(name.toLowerCase());
    return `<Row N="${name}">`
      + `<Cell N="Value" V="${escXml(d.value)}" U="STR"/>`
      + '<Cell N="Prompt" V=""/>'
      + `<Cell N="Label" V="${escXml(d.label)}"/>`
      + '<Cell N="Format" V=""/><Cell N="SortKey" V=""/><Cell N="Type" V="0"/><Cell N="Invisible" V="0"/><Cell N="Verify" V="0"/><Cell N="DataLinked" V="0"/><Cell N="LangID" V="en-US"/><Cell N="Calendar" V="0"/>'
      + '</Row>';
  });
  return `<Section N="Property">${rows.join('')}</Section>`;
}

/** Character rows and the text of a shape: a bold first line, plain lines after it. */
function textOf(shape, style) {
  const container = shape.kind === 'container';
  // Scene font sizes are in pixels; Visio's are in inches.
  const size = inch(style.fontSize ?? 11);
  // A container has no separate header band here, so white header text takes the border colour.
  const color = container && lower(style.text) === '#ffffff' ? (style.stroke ?? '#0F172A') : (style.text ?? '#0F172A');
  const italic = style.italic ? 2 : 0;
  const bold = shape.title || style.bold ? 1 : 0;
  const character = '<Section N="Character">'
    + `<Row IX="0">${cell('Font', 'Calibri')}${cell('Color', color)}${ncell('Style', bold | italic)}${ncell('Size', size)}</Row>`
    + `<Row IX="1">${cell('Font', 'Calibri')}${cell('Color', color)}${ncell('Style', italic)}${ncell('Size', size)}</Row>`
    + '</Section>';
  const first = shape.title ? shape.title : (shape.lines[0] ?? '');
  const rest = shape.title ? shape.lines : shape.lines.slice(1);
  // A container's heading is one line, so it stays inside the band above its members.
  const body = !rest.length ? '' : container ? `<cp IX="1"/>  ${escText(rest.join('  |  '))}` : `\n<cp IX="1"/>${rest.map(escText).join('\n')}`;
  const text = first || rest.length ? `<Text><cp IX="0"/>${escText(first)}${body}</Text>` : '';
  return { character, text };
}
const lower = (s) => String(s ?? '').toLowerCase();
// Text content keeps real line breaks: Visio reads a line feed in <Text> as a new line.
const escText = (value) => cleanText(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const RECT = '<Section N="Geometry" IX="0">'
  + '<Cell N="NoFill" V="0"/><Cell N="NoLine" V="0"/><Cell N="NoShow" V="0"/><Cell N="NoSnap" V="0"/>'
  + '<Row T="RelMoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>'
  + '<Row T="RelLineTo" IX="2"><Cell N="X" V="1"/><Cell N="Y" V="0"/></Row>'
  + '<Row T="RelLineTo" IX="3"><Cell N="X" V="1"/><Cell N="Y" V="1"/></Row>'
  + '<Row T="RelLineTo" IX="4"><Cell N="X" V="0"/><Cell N="Y" V="1"/></Row>'
  + '<Row T="RelLineTo" IX="5"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>'
  + '</Section>';

function boxXml(shape, page, relations) {
  const style = shape.style ?? {};
  const w = inch(shape.w);
  const h = inch(shape.h);
  const pinX = inch(shape.x) + w / 2;
  const pinY = inch(page.height - shape.y) - h / 2;   // Visio measures up from the bottom edge
  const isText = shape.kind === 'text' && shape.role !== 'legend';
  const container = shape.kind === 'container';
  const cells = [
    ncell('PinX', pinX), ncell('PinY', pinY), ncell('Width', w), ncell('Height', h),
    ncell('LocPinX', w / 2, 'Width*0.5'), ncell('LocPinY', h / 2, 'Height*0.5'),
    ncell('Angle', 0), ncell('FlipX', 0), ncell('FlipY', 0), ncell('ResizeMode', 0),
    isText ? ncell('FillPattern', 0) : cell('FillForegnd', style.fill ?? '#FFFFFF') + ncell('FillPattern', 1),
    isText ? ncell('LinePattern', 0) : cell('LineColor', style.stroke ?? '#475569') + ncell('LineWeight', (container ? 1.25 : 1) * PT) + ncell('LinePattern', style.dashed ? 2 : 1),
    ncell('Rounding', isText || container ? 0 : 0.05),
    // Text: containers and notes read from the top left, resources are centred.
    ncell('VerticalAlign', container || shape.role === 'legend' ? 0 : 1),
    ncell('LeftMargin', 6 * PT), ncell('RightMargin', 6 * PT), ncell('TopMargin', 5 * PT), ncell('BottomMargin', 4 * PT),
  ];
  const leftAligned = container || shape.kind === 'text';
  const paragraph = `<Section N="Paragraph"><Row IX="0">${ncell('HorzAlign', leftAligned ? 0 : 1)}</Row></Section>`;
  const user = container
    ? `<Section N="User"><Row N="msvStructureType"><Cell N="Value" V="Container" U="STR"/><Cell N="Prompt" V=""/></Row></Section>`
    : '';
  // Container membership, as Visio records it: the container lists its members
  // (1) and each member names the containers it is in (4).
  const members = relations.membersOf.get(shape.id) ?? [];
  const parents = relations.parentsOf.get(shape.id) ?? [];
  const depends = [
    ...(members.length ? [`DEPENDSON(1,${members.map((m) => `Sheet.${m}!SheetRef()`).join(',')})`] : []),
    ...(parents.length ? [`DEPENDSON(4,${parents.map((m) => `Sheet.${m}!SheetRef()`).join(',')})`] : []),
  ];
  if (depends.length) cells.push(`<Cell N="Relationships" V="0" F="SUM(${depends.join(',')})"/>`);
  const { character, text } = textOf(shape, style);
  const label = shape.title || shape.lines[0] || shape.role;
  return `<Shape ID="${shape.id}" NameU="${escXml(shapeName(label, shape.id))}" Name="${escXml(shapeName(label, shape.id))}" Type="Shape" LineStyle="0" FillStyle="0" TextStyle="0">`
    + cells.join('') + character + paragraph + user + propertySection(shape.data) + (isText ? RECT.replace('<Cell N="NoFill" V="0"/><Cell N="NoLine" V="0"/>', '<Cell N="NoFill" V="1"/><Cell N="NoLine" V="1"/>') : RECT) + text
    + '</Shape>';
}

function connectorXml(c, id, page) {
  const bx = inch(c.x1);
  const by = inch(page.height - c.y1);
  const ex = inch(c.x2);
  const ey = inch(page.height - c.y2);
  const length = Math.hypot(ex - bx, ey - by);
  const cells = [
    ncell('PinX', (bx + ex) / 2, '(BeginX+EndX)/2'), ncell('PinY', (by + ey) / 2, '(BeginY+EndY)/2'),
    ncell('Width', length, 'SQRT((EndX-BeginX)^2+(EndY-BeginY)^2)'), ncell('Height', 0),
    ncell('LocPinX', length / 2, 'Width*0.5'), ncell('LocPinY', 0, 'Height*0.5'),
    ncell('Angle', Math.atan2(ey - by, ex - bx), 'ATAN2(EndY-BeginY,EndX-BeginX)'),
    ncell('FlipX', 0), ncell('FlipY', 0), ncell('ResizeMode', 0),
    ncell('BeginX', bx), ncell('BeginY', by), ncell('EndX', ex), ncell('EndY', ey),
    ncell('ObjType', 2),
    cell('LineColor', '#475569'), ncell('LineWeight', 1 * PT), ncell('LinePattern', c.dashed ? 2 : 1),
    ncell('BeginArrow', c.both ? 4 : 0), ncell('EndArrow', 4), ncell('BeginArrowSize', 2), ncell('EndArrowSize', 2),
    ncell('FillPattern', 0),
    // The label sits on the middle of the line, on a white background, and stays upright.
    ncell('TxtPinX', length * (c.labelT ?? 0.5), `Width*${num(c.labelT ?? 0.5)}`), ncell('TxtPinY', 0, 'Height*0.5'),
    ncell('TxtWidth', Math.max(length, 1.4), 'MAX(Width,1.4)'), ncell('TxtHeight', 0.25),
    ncell('TxtLocPinX', Math.max(length, 1.4) / 2, 'TxtWidth*0.5'), ncell('TxtLocPinY', 0.125, 'TxtHeight*0.5'),
    ncell('TxtAngle', -Math.atan2(ey - by, ex - bx), '-Angle'),
    cell('TextBkgnd', '#FFFFFF'),
  ];
  const character = `<Section N="Character"><Row IX="0">${cell('Font', 'Calibri')}${cell('Color', '#334155')}${ncell('Style', 0)}${ncell('Size', inch(10))}</Row></Section>`;
  const geometry = '<Section N="Geometry" IX="0">'
    + '<Cell N="NoFill" V="1"/><Cell N="NoLine" V="0"/><Cell N="NoShow" V="0"/><Cell N="NoSnap" V="0"/>'
    + '<Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>'
    + `<Row T="LineTo" IX="2">${ncell('X', length, 'Width')}<Cell N="Y" V="0"/></Row>`
    + '</Section>';
  const name = shapeName(`Link ${c.label}`, id);
  return `<Shape ID="${id}" NameU="${escXml(name)}" Name="${escXml(name)}" Type="Shape" LineStyle="0" FillStyle="0" TextStyle="0">`
    + cells.join('') + character + propertySection(c.data) + geometry
    + (c.label ? `<Text><cp IX="0"/>${escText(c.label)}</Text>` : '')
    + '</Shape>';
}

function pageXml(page) {
  // Container membership from the scene's parent links.
  const membersOf = new Map();
  const parentsOf = new Map();
  for (const s of page.shapes) {
    if (s.parent === null || s.parent === undefined) continue;
    if (!membersOf.has(s.parent)) membersOf.set(s.parent, []);
    membersOf.get(s.parent).push(s.id);
    parentsOf.set(s.id, [s.parent]);
  }
  const relations = { membersOf, parentsOf };
  const base = page.shapes.length;
  const shapes = page.shapes.map((s) => boxXml(s, page, relations));
  const connects = [];
  page.connectors.forEach((c, i) => {
    const id = base + i + 1;
    shapes.push(connectorXml(c, id, page));
    // FromPart 9 and 12 are the begin and end point of a 1-D shape; ToPart 3 is the whole shape (its pin).
    connects.push(`<Connect FromSheet="${id}" FromCell="BeginX" FromPart="9" ToSheet="${c.from}" ToCell="PinX" ToPart="3"/>`);
    connects.push(`<Connect FromSheet="${id}" FromCell="EndX" FromPart="12" ToSheet="${c.to}" ToCell="PinX" ToPart="3"/>`);
  });
  return HEAD
    + `<PageContents xmlns="${NS_MAIN}" xmlns:r="${NS_R}" xml:space="preserve">`
    + `<Shapes>${shapes.join('')}</Shapes>`
    + (connects.length ? `<Connects>${connects.join('')}</Connects>` : '')
    + '</PageContents>';
}

function documentXml() {
  // One style sheet (ID 0) that every shape names: thin dark line, white fill, 11pt text.
  return HEAD
    + `<VisioDocument xmlns="${NS_MAIN}" xmlns:r="${NS_R}" xml:space="preserve">`
    + '<DocumentSettings TopPage="0" DefaultLineStyle="0" DefaultFillStyle="0" DefaultTextStyle="0" DefaultGuideStyle="0">'
    + '<GlueSettings>9</GlueSettings><SnapSettings>65847</SnapSettings><SnapExtensions>34</SnapExtensions><SnapAngles/><DynamicGridEnabled>1</DynamicGridEnabled><ProtectStyles>0</ProtectStyles><ProtectShapes>0</ProtectShapes><ProtectMasters>0</ProtectMasters><ProtectBkgnds>0</ProtectBkgnds>'
    + '</DocumentSettings>'
    + '<Colors><ColorEntry IX="0" RGB="#000000"/><ColorEntry IX="1" RGB="#FFFFFF"/></Colors>'
    + '<FaceNames><FaceName NameU="Calibri" UnicodeRanges="-536859905 -1073732485 9 0" CharSets="536871423 0" Panose="2 15 5 2 2 2 4 3 2 4" Flags="325"/></FaceNames>'
    + '<StyleSheets><StyleSheet ID="0" NameU="No Style" IsCustomNameU="1" Name="No Style" IsCustomName="1">'
    + '<Cell N="EnableLineProps" V="1"/><Cell N="EnableFillProps" V="1"/><Cell N="EnableTextProps" V="1"/><Cell N="HideForApply" V="0"/>'
    + `<Cell N="LineWeight" V="${num(PT)}"/><Cell N="LineColor" V="#475569"/><Cell N="LinePattern" V="1"/><Cell N="Rounding" V="0"/>`
    + '<Cell N="EndArrowSize" V="2"/><Cell N="BeginArrow" V="0"/><Cell N="EndArrow" V="0"/><Cell N="LineCap" V="0"/><Cell N="BeginArrowSize" V="2"/>'
    + '<Cell N="FillForegnd" V="#FFFFFF"/><Cell N="FillBkgnd" V="#000000"/><Cell N="FillPattern" V="1"/>'
    + '<Cell N="ShdwPattern" V="0"/>'
    + `<Cell N="LeftMargin" V="${num(4 * PT)}"/><Cell N="RightMargin" V="${num(4 * PT)}"/><Cell N="TopMargin" V="${num(4 * PT)}"/><Cell N="BottomMargin" V="${num(4 * PT)}"/>`
    + '<Cell N="VerticalAlign" V="1"/><Cell N="TextBkgnd" V="0"/><Cell N="DefaultTabStop" V="0.5"/><Cell N="TextDirection" V="0"/>'
    + `<Section N="Character"><Row IX="0"><Cell N="Font" V="Calibri"/><Cell N="Color" V="#0F172A"/><Cell N="Style" V="0"/><Cell N="Case" V="0"/><Cell N="Pos" V="0"/><Cell N="FontScale" V="1"/><Cell N="Size" V="${num(11 * PT)}"/></Row></Section>`
    + '<Section N="Paragraph"><Row IX="0"><Cell N="IndFirst" V="0"/><Cell N="IndLeft" V="0"/><Cell N="IndRight" V="0"/><Cell N="SpLine" V="-1.2"/><Cell N="SpBefore" V="0"/><Cell N="SpAfter" V="0"/><Cell N="HorzAlign" V="1"/><Cell N="Bullet" V="0"/></Row></Section>'
    + '</StyleSheet></StyleSheets>'
    + '<DocumentSheet NameU="TheDoc" IsCustomNameU="1" Name="TheDoc" IsCustomName="1" LineStyle="0" FillStyle="0" TextStyle="0"/>'
    + '</VisioDocument>';
}

/** Legal, unique Visio page names (at most 31 characters keeps every Visio version happy). */
export function visioPageNames(names) {
  const used = new Set();
  return names.map((name, i) => {
    let base = cleanText(name).replace(/[\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31).trim() || `Page-${i + 1}`;
    let candidate = base;
    for (let k = 2; used.has(candidate.toLowerCase()); k++) {
      const suffix = ` (${k})`;
      candidate = base.slice(0, 31 - suffix.length).trim() + suffix;
    }
    used.add(candidate.toLowerCase());
    base = candidate;
    return base;
  });
}

/**
 * Write a laid-out scene as a .vsdx package.
 * @param scene  from buildScene()
 * @param opts   { title, generator, date? } (date is left out by default so output is reproducible)
 * @returns {Buffer}
 */
export function sceneToVsdx(scene, { title, generator, date } = {}) {
  const pages = scene.pages;
  const names = visioPageNames(pages.map((p) => p.name));
  const creator = cleanText(generator ?? scene.generator ?? 'SpartanAtlas') || 'SpartanAtlas';
  const docTitle = cleanText(title ?? scene.title ?? 'SpartanAtlas diagram');
  const entries = [];
  const add = (name, data) => entries.push({ name, data });

  add('[Content_Types].xml', HEAD
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + `<Default Extension="rels" ContentType="${TYPE.rels}"/>`
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + `<Override PartName="/visio/document.xml" ContentType="${TYPE.document}"/>`
    + `<Override PartName="/visio/pages/pages.xml" ContentType="${TYPE.pages}"/>`
    + pages.map((p, i) => `<Override PartName="/visio/pages/page${i + 1}.xml" ContentType="${TYPE.page}"/>`).join('')
    + `<Override PartName="/visio/windows.xml" ContentType="${TYPE.windows}"/>`
    + `<Override PartName="/docProps/core.xml" ContentType="${TYPE.core}"/>`
    + `<Override PartName="/docProps/app.xml" ContentType="${TYPE.app}"/>`
    + '</Types>');

  add('_rels/.rels', HEAD
    + `<Relationships xmlns="${NS_PKG_REL}">`
    + `<Relationship Id="rId1" Type="${REL.document}" Target="visio/document.xml"/>`
    + `<Relationship Id="rId2" Type="${REL.core}" Target="docProps/core.xml"/>`
    + `<Relationship Id="rId3" Type="${REL.app}" Target="docProps/app.xml"/>`
    + '</Relationships>');

  const stamp = date ? new Date(date) : null;
  const w3c = stamp && !Number.isNaN(stamp.getTime()) ? stamp.toISOString().replace(/\.\d{3}Z$/, 'Z') : null;
  add('docProps/core.xml', HEAD
    + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
    + `<dc:title>${escXml(docTitle)}</dc:title>`
    + `<dc:creator>${escXml(creator)}</dc:creator>`
    + `<cp:lastModifiedBy>${escXml(creator)}</cp:lastModifiedBy>`
    + (w3c ? `<dcterms:created xsi:type="dcterms:W3CDTF">${w3c}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${w3c}</dcterms:modified>` : '')
    + '</cp:coreProperties>');

  add('docProps/app.xml', HEAD
    + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
    + `<Application>${escXml(creator)}</Application>`
    + `<Pages>${pages.length}</Pages>`
    + `<TitlesOfParts><vt:vector size="${names.length}" baseType="lpstr">${names.map((n) => `<vt:lpstr>${escXml(n)}</vt:lpstr>`).join('')}</vt:vector></TitlesOfParts>`
    + '</Properties>');

  add('visio/document.xml', documentXml());
  add('visio/_rels/document.xml.rels', HEAD
    + `<Relationships xmlns="${NS_PKG_REL}">`
    + `<Relationship Id="rId1" Type="${REL.pages}" Target="pages/pages.xml"/>`
    + `<Relationship Id="rId2" Type="${REL.windows}" Target="windows.xml"/>`
    + '</Relationships>');

  add('visio/windows.xml', HEAD
    + `<Windows ClientWidth="1600" ClientHeight="900" xmlns="${NS_MAIN}" xmlns:r="${NS_R}" xml:space="preserve">`
    + '<Window ID="0" WindowType="Drawing" WindowState="1073741824" WindowLeft="0" WindowTop="0" WindowWidth="1600" WindowHeight="900" ContainerType="Page" Page="0" ViewScale="-1" ViewCenterX="0" ViewCenterY="0">'
    + '<ShowRulers>1</ShowRulers><ShowGrid>0</ShowGrid><ShowPageBreaks>0</ShowPageBreaks><ShowGuides>1</ShowGuides><ShowConnectionPoints>1</ShowConnectionPoints><GlueSettings>9</GlueSettings><SnapSettings>65847</SnapSettings><SnapExtensions>34</SnapExtensions><SnapAngles/><DynamicGridEnabled>1</DynamicGridEnabled><TabSplitterPos>0.5</TabSplitterPos>'
    + '</Window></Windows>');

  add('visio/pages/pages.xml', HEAD
    + `<Pages xmlns="${NS_MAIN}" xmlns:r="${NS_R}" xml:space="preserve">`
    + pages.map((p, i) => {
      const w = inch(p.width);
      const h = inch(p.height);
      return `<Page ID="${i}" NameU="${escXml(names[i])}" Name="${escXml(names[i])}" ViewScale="-1" ViewCenterX="${num(w / 2)}" ViewCenterY="${num(h / 2)}">`
        + '<PageSheet LineStyle="0" FillStyle="0" TextStyle="0">'
        + ncell('PageWidth', w) + ncell('PageHeight', h) + ncell('ShdwOffsetX', 0.125) + ncell('ShdwOffsetY', -0.125)
        + '<Cell N="PageScale" V="1" U="IN_F"/><Cell N="DrawingScale" V="1" U="IN_F"/>'
        + ncell('DrawingSizeType', 3) + ncell('DrawingScaleType', 0) + ncell('InhibitSnap', 0)
        + ncell('PageLockReplace', 0) + ncell('PageLockDuplicate', 0) + ncell('UIVisibility', 0) + ncell('ShdwType', 0) + ncell('ShdwObliqueAngle', 0) + ncell('ShdwScaleFactor', 1)
        + ncell('DrawingResizeType', 1) + ncell('PageShapeSplit', 1)
        + '</PageSheet>'
        + `<Rel r:id="rId${i + 1}"/>`
        + '</Page>';
    }).join('')
    + '</Pages>');

  add('visio/pages/_rels/pages.xml.rels', HEAD
    + `<Relationships xmlns="${NS_PKG_REL}">`
    + pages.map((p, i) => `<Relationship Id="rId${i + 1}" Type="${REL.page}" Target="page${i + 1}.xml"/>`).join('')
    + '</Relationships>');

  pages.forEach((p, i) => add(`visio/pages/page${i + 1}.xml`, pageXml(p)));
  return zipSync(entries);
}

/**
 * The graph as an editable Visio drawing.
 * @param graph  a SpartanAtlas graph, already narrowed to what should be drawn
 * @param opts   { title, generator, maxShapes?, date? }
 * @returns {Buffer} the .vsdx file
 */
export function toVsdx(graph, opts = {}) {
  return sceneToVsdx(buildScene(graph, opts), opts);
}
