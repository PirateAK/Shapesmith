# Shapesmith

A shape-assembly drawing tool for CNC routers and plasma tables. Draw or drop
primitives, connect them at shared points, mirror a finished side into a whole
part, letter a name onto it, import an SVG or DXF when someone else has already
drawn the motif, and export DXF / SVG / JSON / PNG.

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # geometry unit tests
npm run build    # typecheck + production bundle
npm run bundle   # …and fold it into one file: dist/shapesmith.html
```

## Taking it to the shop

`npm run bundle` writes **dist/shapesmith.html** — the whole app in one file with
its script and stylesheet inlined, no server and no internet needed. Copy it to a
USB stick and open it there.

One caveat worth knowing before you go: **Chrome does not allow the browser
database on `file://` pages**, so a single file opened straight from the stick
cannot keep a gallery or restore an autosave — it will tell you so in the status
line on opening. Drawing, imports and every export (DXF, SVG, JSON, PNG, JPG)
still work, so it is fine for cutting a test piece. To keep the gallery as well,
serve the folder instead:

```bash
npm run preview   # http://localhost:4173 — the built copy, over http
```

If Node is not on the shop machine, carry **dist/** and **shapesmith.html**
together: the folder is the same build, and any static server will do.

`npm run bundle` also drops **dist/quick-start.html** beside the app: one printable
page on A4 or US Letter — no paper size is forced, and the layout is sized to the
smaller of the two — with the tools and their keys, the build-a-part order, the three layers and
the order they cut in, which export is for what, and the checks to run before the
bit drops. It is a copy of [scripts/quick-start.html](scripts/quick-start.html), so
edit that file and rebuild rather than editing the copy in `dist/`. Print it on the
shop machine and pin it up; a sheet that lives on the same stick cannot drift out
of step with the build.

Both the app and the sheet carry the same stamp — `v0.1.0 · 30 Oct 2026` in the
header — which is the `version` from `package.json` and the day the build ran, in
a fixed format rather than the machine's locale. Match the paper against the app
before trusting the paper: it was printed from *a* build, and the sheet is only as
current as the one on the stick. Bump `version` when you ship a new one — two
builds on the same day read the same date, so the version is what tells them apart.

Click the stamp and the **build panel** opens: the version, the build date, and what
changed in that build. The notes are hand-written in
[src/app/build-notes.ts](src/app/build-notes.ts) — add an entry when you bump the
version. If there is no entry for the version that is running, the panel says so
rather than showing the notes for some other build, which is the only honest thing
it can do.

**Report a problem** opens a mail draft with the subject and body already written — a
prompt for what happened, then the build details — addressed to the address in
[src/app/report.ts](src/app/report.ts). There is no server and no issue tracker behind
this app, so a draft is the honest mechanism: you can read it before it is sent, and it
works offline. The same details also go on the clipboard, because a shop machine may
have no mail client and an embedded browser may block the hand-off; the panel says
"prepared", never "sent", since it cannot see whether a window appeared.

**Copy details** puts a small block on the clipboard for a bug report: version, build
date, browser, platform, screen and scale, the units, and how many nodes and edges
the open drawing has. If the clipboard refuses — a page opened from a stick has no
permission in some browsers — the same block appears in the panel instead, selectable
by hand, because a failed copy that says nothing is worse than no button at all.

### What to check on the machine

1. **Reopen a saved drawing** and confirm the board, the layers and the bits by
   pass come back as they were on the office machine.
2. **Export DXF, open it in your CAM.** Three layers — `ENGRAVE`, `INSIDE`,
   `OUTSIDE` — each with its own depth in the layer name. The order is engrave
   first, outline last.
3. **Cut a small plaque** with the V-bit on the lettering and an endmill on the
   outline, and compare the groove width against the window's **Plan** view. If
   the letters are thinner than they look on screen, the V-bit angle or the
   engrave depth is what to change, and the preview should have predicted it.
4. **Measure the part against the drawing.** If it is small by exactly the bit
   diameter, turn compensation on; if it is small by a few tenths all round, that
   is the machine, not the file. With tabs on, check that the part is still held
   when the outline pass ends — if it came free, the CAM joined the pieces or made
   its own gaps, and the two schemes fought.
5. **Try the JSON round trip** — export the drawing, then open it again on the
   office machine. Geometry, layers, bits and board should all arrive intact.

Write down what disagreed with the screen. A preview that is wrong is a bug worth
fixing; a preview that is right and a machine that cuts otherwise is a machine
setting, and knowing which is which is the whole point of the test.

## The model in one paragraph

A drawing is a **graph of nodes and edges**, not a pile of independent shapes.
Every endpoint, corner and marker point is a node; a segment or arc is an edge
between two nodes. Welding two points does not add a constraint — it merges them
into one node, so connected geometry is *exactly* connected and closed outlines
can be found by walking the graph. That is what makes the export survive contact
with CAM software. Arcs are exact circular arcs stored DXF-style as a bulge
(`tan(sweep/4)`), so they never have to be approximated on export.

All coordinates are millimetres, y-up.

## Units

The **units** selector in the toolbar switches the interface between millimetres
and inches. It changes what you type and what you read, never what is stored: the
drawing, the project file and every export stay in millimetres.

- Every length field follows it — board size, mirror gap, move amounts, reference
  width and trace detail — and keeps its value across a switch (24 × 12 in becomes
  609.6 × 304.8 mm and back again).
- The cursor readout leads with the chosen unit and shows the other after it.
  Lengths that land on a sixteenth print as a fraction, the way a tape measure
  reads: `3 1/2 in`, not `3.5`.
- The grid switches to inch fractions in inch mode, so a grid snap lands on
  1/8 in, 1/4 in and so on instead of on round millimetres.
- The choice is remembered between sessions.

## The board

Set a **width × height** in the toolbar and press **Set**. A dashed outline
appears: that is the board you are designing for, in millimetres, with a corner
tick at each corner. Its centre lines are drawn faintly because they are the
**mirror axes**.

On an empty drawing the board starts with its corner at the origin, the way you
would zero a router at the corner of the stock. On a drawing that already has
geometry the board centres on it. Resizing keeps the centre, so the mirror axes
stay put while the board grows.

The board is a guide, never cut geometry: it does not appear in SVG, DXF or JSON
output. Board corners, edge midpoints and the centre are snap targets, so you can
build straight onto the outline.

## The plaque workflow

1. **Set the board** to the finished size, e.g. `300 × 200`.
2. Draw **one half** of the outline, working up to the board's centre line. Every
   piece you drop welds to the joint it lands on, so the chain is one continuous
   run of geometry.
3. Select that half (`Ctrl+A`) and press **Mirror H**. The copy is mirrored about
   the board's vertical centre line and its seam nodes are welded to the
   originals, so you get one closed symmetric outline at exactly the right width —
   no gap arithmetic.
4. Build the bottom half the same way and press **Mirror V** for the top, or draw
   the joining edges directly between the two sides.
5. Want the part wider than the half you drew? Set **gap** and mirror again; the
   copy is pushed exactly that far away from the centre line and nothing welds.
6. **Weld** or **Heal gaps** before exporting, then send DXF to your CAM program.

With no board set, Mirror H/V mirrors about the selection's own edge instead (the
old behaviour), and **Shift**+click builds the copy on the left/below.

## Reference image

**Load image…** in the sidebar puts a photo or sketch behind the drawing so you
can trace its outline with the line and arc tools. It is inserted faded, fitted
inside the board and centred, with a dashed border showing its extent.

- **width** is the important one: a picture has no scale, so tell the tool how
  wide the subject really is. Everything you trace is then dimensionally correct.
- **height** is the other side. With **lock** ticked (the default) the two move
  together: type either one, press Enter, and the picture keeps its shape. Type a
  width of 450 and the height follows from the aspect — 225 for a 2:1 photo.
- **lock** off sets each side on its own, which stretches the picture. Traced
  geometry is stretched the same way, so this is for a photo taken at an angle or
  a sketch that is slightly off square, not for everyday sizing. The setting is
  remembered between loads.
- **fade** controls opacity, because the reference has to sit under your lines
  without hiding them.
- **visible** hides it when you want to check the outline on its own.
- **Centre** puts it back on the middle of the board.

The image is scaled down to 1400 px on its longest side and stored as JPEG inside
the project, so saving the drawing and reopening it keeps the reference (a
900 × 900 test image is about 28 kB in the file). Undo history shares the image
bytes rather than copying them into every step.

The reference is **never exported** — SVG, DXF and PNG all leave it out. It is a
tracing aid, not geometry.

## Tracing the reference

**Trace to shapes** turns the loaded reference into editable lines and arcs, sized
through the image's millimetre rectangle — set **width (mm)** first and the
geometry comes out at real size.

- **outline** follows the edge of the ink. Use it for a photo of the part, a
  silhouette or a filled shape. Holes become their own closed loops.
- **line centre** thins drawn strokes to a centre line and follows that. Use it
  for a sketch or line drawing, where an outline would give you both sides of
  every pen stroke.
- **detail (mm)** is the tolerance the result is allowed to stray from the ink.
  Smaller follows wobbly edges more closely at the cost of more nodes. It is
  floored at one pixel of the working image, because that is the resolution the
  picture actually has.
- **arcs** fits true arcs wherever the shape is circular, so a rounded corner
  exports as G2/G3 rather than a row of facets. Turn it off to get straight
  segments only.
- **invert** swaps which side of the threshold counts as ink — needed when you
  load a light drawing on a dark background and get the negative.

Traced geometry is ordinary geometry: it arrives selected, so you can weld it,
mirror it or drag it into place immediately. Corners stay corners, arcs are cut
into pieces of at most half a turn, and the result is joined end to end — no gaps
between consecutive edges. Tracing is still a starting point: a busy photo will
need tidying by hand, and nothing here replaces a clean outline you can draw
directly.

## Sketching by hand

**Sketch** (`S`) is for the napkin drawing. Drag one stroke on the canvas and the
rough shape is read when you let go: a circle comes back as a true circle, a
rectangle as four square corners, a straight line as a line. Anything else — a
scroll, a shield's side, a blob — comes back as a path fitted with lines and arcs
that stay close to your hand, closed if the ends met.

The status line says what it read and how far your hand strayed: `circle 2 9/16 in
across · within 0.028 in of your stroke`. If that reading is wrong, `Ctrl+Z` takes
it back and you can draw it again; there is no dialog to dismiss.

A recognised shape is ordinary geometry — nodes, edges, arcs — so it welds to the
rest of the drawing, mirrors, offsets, and exports. Nothing in the file knows it
was drawn by hand.

How it decides:

- The test is **two-way**. Measuring only how far the stroke strays from the clean
  shape would accept an L drawn inside a rectangle, because every point of an L is
  near that rectangle. So the clean shape is sampled back against the stroke too: a
  shape has to be covered by the stroke as well as fit it. That is what stops a
  half-drawn circle being completed into a circle you did not draw.
- The **tolerance grows with the drawing** — 3% of its diagonal, held between 1.5
  and 6 mm. A 2 mm tremor across a 200 mm plaque is a clean edge; the same 2 mm on
  a 10 mm letter is a different shape. A small stroke has to be drawn more neatly,
  which is also how a hand behaves at that size.
- A **rectangle is the tightest box round the stroke, at any angle**, so a side
  drawn at a slant stays at that slant instead of being forced upright. It is the
  outer box, so a wobbly hand adds a fraction of a millimetre to the size.
- A **circle must close**: an arc stops well short, so it comes back as a path and
  the part you did not draw is not invented for you.

Limits worth knowing: one stroke at a time, and only circles, rectangles and lines
are recognised — a hand-drawn triangle comes back as a three-segment path, which
cuts the same but is not called a triangle. Freehand does not snap to the grid;
snapping a rough circle's points would give you the grid's shape rather than yours.
Multi-stroke drawings are still built from the ordinary tools, or by drawing each
piece and welding the joints.

## Placing a part exactly

The **at** fields in the toolbar are both a readout and a control: they show the
lower-left corner of the current selection, and typing a coordinate and pressing
**Enter** (or **Go**) moves the selection so that corner lands there. Arrow-spin
or type in either unit; the value is exact, not snapped to the grid.

Lower-left corner rather than centre, because stock is zeroed at a corner and the
board starts at the origin the same way — *at 0, 0* puts the part on the corner of
the material. **move** is the same idea in relative terms: dx/dy from where it sits
now. Both are one undo step.

## Aligning and centring

The **align** control next to it does two related jobs, chosen from one list:

- **board centre** puts the whole selection in the middle of the board, both ways.
  It needs a board — with none set it says so rather than guessing.
- **left / right / top / bottom edges** and **centres across / centres up** line up
the *separate pieces* of the selection. Select two or more shapes and every piece
moves so that edge or centre line coincides.
- **spread evenly** takes three or more pieces and evens the **gaps** between them,
  keeping the two end pieces where they are so the row keeps its overall extent.
  It works along whichever axis the pieces are laid out on — a row spreads across,
  a stack spreads up the page — and the gaps are reported, so you know what you
  got. If the pieces are too big for the span they overlap, and it says by how
  much rather than quietly refusing.
- **pack at gap** lays the pieces out at exactly one gap apart and needs only two
  of them — there is a target spacing whether or not anything sits between. The
  first piece stays put and the rest follow it, so a row tightens towards its
  first part instead of drifting across the stock. Packing changes the spacing
  only: it does not move anything up or down the page, so a ragged row stays
  ragged and line it up separately with **centres up** if you want that too.
- **fill board with copies** repeats the selection across the board, one gap
  apart, which is how a sheet of plaques gets laid out. The tile is the whole
  selection, so pack a row first if the tile should be a row. The gap box works
  the same way: empty means one bit diameter, so the parts come off the machine
  with a cut between them.

Leave the **gap** box next to it empty and the pieces keep the spacing they
already have. Type a value instead and the row is laid out at exactly that gap:
the first piece stays where it is and the others follow it, so the row grows or
shrinks to suit the number you asked for — the gap you type is the gap you get,
whatever the pieces weigh — and the confirmation reads it back in the current
unit. Negative values are allowed and pull the pieces into each other by that
much, which the confirmation says plainly.

Packing and filling with the **gap** box empty use one **bit** diameter, the
tightest the machine can cut between two parts, so a sheet of parts can be laid
out for cutting without typing a number at all.

Filling starts at the board's lower-left corner: that is the arrangement that puts
the most parts on the stock, since any other starting point wastes slack at both
ends. The tile is moved to the corner before it is repeated, and the status bar
says what it did — `filled the board from its lower-left corner with 20 copies —
3 × 7 at 6 mm gaps`. Copies are separate geometry, not welded to each other or to
the original, because a sheet of parts is cut apart; one undo takes the whole fill
back.

It is a grid, not a nesting solver: parts are never rotated or slid to squeeze in
one more row, so a tile that does not divide the board neatly leaves the spare
strip at the right and the top. A tile too big for a second copy is refused with a
reason rather than squeezed, and a tile larger than the board is a different job.

The **edge** margin in the Nesting panel keeps a strip clear along every board
edge — that is where the clamps go, and it gives the bit room to leave the cut. It
is stored with the drawing the way the bit is, so reopening a job brings the
margin back, and the status bar says when it was applied: `... at 6 mm gaps, 15 mm
off the edge`. A margin large enough to leave no room for a second copy is refused
with a reason, and the margin applies to the usable board, so the count drops when
you widen it — which is the point of setting it before you fill.

Spacing and placing measure the **outline that gets cut**, not the nodes. A bulged
edge can stand well outside its own endpoints — the round end of the example
capsule reaches 17.5 mm past the line its nodes sit on — so gaps and edges are
taken from the arcs as drawn. That is what makes a typed gap a real gap between
two parts, and it is why **at** puts the tip of an arc on the coordinate rather
than the node behind it.

Pieces are found by walking the drawing's own connections, not the selection, so
two shapes that touch are treated as one piece — which is what you want when a
motif is welded together. Aligning needs two pieces to mean anything, and an
already-aligned selection is left alone instead of nudging it by a hair.

## Sizing and measuring

Select anything and its **width × height** is written under it, in the current
unit — `50 × 30 mm`, or `2 × 1 3/16 in` in inches. It is drawn from the outline
that gets cut, so an arc's bulge counts and a rotated piece reads as the box it
actually fills. The numbers follow the geometry while you work: drag a piece and
they scroll with it, turn it and they change as it turns, because the box is
recalculated each frame rather than reported once the mouse comes up. A faint
dashed box sits round the selection so it is clear what is being measured, and a
single marker point has no size, so it shows nothing.

The **Measure** tool (`D`) answers the other question: how far apart are two
points. Click one, click the other — joints snap on both ends, so
joint-to-joint is exact — and the canvas keeps the reading: a dashed line between
the two ends, thin legs across and up, the span written along the middle and each
leg labelled once it is long enough to read. The status bar repeats it in both
units at once: `distance 68.01 mm (2.677 in) · across 55, up 40`.

A measurement is a reading, not geometry. Nothing is added to the drawing, so
nothing lands in an export, no undo step is used, and the amount of cut path does
not change. Picking another tool puts it away, and `Esc` clears it.

The same unit box governs all of it: switch **units** to inches and the grid, the
readouts, the typed fields and both tools follow.

### Typing a size

The readout is also the control. **Size** in the sidebar shows the selection's
width and height, and typing into either one resizes the selection to that
number — **Enter** or leaving the field applies it, and it is one undo step.

It grows from its lower-left corner, the same corner **at** places, so a piece set
at 0, 0 and sized to 300 wide finishes there rather than wandering across the
board. With **even** ticked, the side you did not type follows in step: type the
width and the height keeps the proportions. Untick it and each side moves alone,
which is how a plain rectangle is stretched into a panel.

Curved pieces are the exception, and it is not something to work around: an arc
here is stored as a fraction of a circle, so a selection containing one can only
be scaled evenly — squashing it one way would need ovals the drawing has no way
to hold. **even** is how you resize those, and the status bar says so if you try
it the other way rather than quietly turning every curve into a string of
straight lines. A side that is already flat (the height of a horizontal line) is
reported the same way instead of dividing by nothing.

### Dragging a corner

Select a piece and four small handles appear just outside the corners of its box.
Drag one and the selection scales about the **opposite** corner, which stays put
with everything welded to it — the same rule the size fields use, in the direction
of your hand.

The corner follows the **grid**: with grid snap on it lands on grid steps, so a
panel dragged out reads 60, 65, 75 mm as you go and the status line shows the size
while the drag is happening. Turn grid snap off and the corner follows the pointer
freely, for a size that is not a round number.

The handles sit *outside* the box for a reason: a joint at the corner of the
selection is still a joint, and pressing it moves the joint rather than resizing
the piece. A piece containing arcs keeps its proportions during the drag — the
axis the pointer moved furthest drives both, because a bulge cannot be squashed
one way — and nothing can be dragged inside out: half a millimetre is the floor,
and a piece dragged past its anchor stops there instead of turning over.

### A line's length and angle

Select one straight edge and **length** and **angle** fill in below the size.
Type the length the piece needs and the line keeps its direction; type the angle
and it keeps its length. Both move the end that stays put — the end with no other
edge on it — so a line hanging off a welded joint grows away from the joint and
leaves the weld alone rather than tearing a hairline gap into it. The angle is
measured anticlockwise from straight right, so `90` points up the board and `-45`
is stored as `315`.

Both fields go blank with anything else selected, because there is no single
length to report: a rectangle's size is its width and height, and an arc's length
is a sweep rather than a distance between two points.

## Keys

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| `V` | Select | `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / redo |
| `P` | Marker point | `Ctrl+A` | Select all |
| `L` | Line | `Ctrl+C` / `Ctrl+V` | Copy / paste |
| `A` | Arc — two ends, then bow | `Ctrl+D` | Duplicate |
| `R` | Rectangle | `Del` | Delete |
| `C` | Circle | `F` / `Shift+F` | Flip horizontally / vertically |
| `W` | Weld selected points | `M` / `Shift+M` | Mirror horizontally / vertically |
| `G` | Heal gaps under 0.5 mm | `X` | Detach edge from joints |
| `T` | Rotate | `Tab` | Turn the selection one more step (rotate tool) |
| `Shift+T` | Lettering | `D` | Measure between two points |
| `S` | Sketch — read a rough stroke | | |
| `Esc` | Release the selection, or cancel a half-drawn shape | `0` | Zoom to fit |
| `Space`+drag / middle-drag | Pan | | |

Wheel zooms at the cursor. A sideways wheel — the two-finger swipe on a laptop
trackpad — scrolls the drawing instead, and so does `Shift`+wheel from a plain
mouse; that is how a piece dropped past the right-hand edge is reached. `0` or
**Fit** frames everything, board and stray piece alike. Click-click or press-drag
both draw.

**Arc** is clicked ends-first: put the start down, put the far end down, and then
move the pointer to bow the arc out from the chord between them — either side, as
deep as you like — and click once more to finish. The two ends snap and weld like
any other node; the bow does not, because it is only a shape control and never
becomes part of the drawing. `Esc` abandons a half-drawn arc.

## Rotating

**Rotate** in the Draw panel turns the selected shape, or the whole selection, one
step at a time. Set the step in **turn** — degrees, anticlockwise, `90` by default
— and then each click on the canvas, each press of **Tab**, or pressing the Rotate
button again turns it another step. The selection stays selected throughout, so you
can keep turning until the shape sits where you want it; the pivot is shown as a
small cross at the centre of the selection, and that is what it turns about.

The angle is free: `15`, `7.5`, `-90` all work, and the status bar reports the step
(`turned 4 points 90° about the selection centre`). One undo per step, so a mistyped
angle costs a few `Ctrl+Z` rather than the drawing.

**Alt-click** the canvas to aim the tool: the pivot moves to the point you clicked,
snapping to joints, endpoints, midpoints, the centre of an arc and the grid before
falling back to the bare cursor position, so a piece can be turned about its own
corner or about the joint where it meets another piece. The marker turns pink when
the pivot has been aimed rather than sitting on the selection centre, and the status
bar gives the coordinates (`pivot at 3.642, 0 in — click to turn about it`). An
aimed pivot survives every following click and Tab; switching tools or releasing
the selection puts it back on the centre. Alt-clicking on an ordinary grid spot is
fine too — that is the pivot then, and the snap ring shows exactly where.

Every turn leaves its sweep on the canvas for a moment: a dashed arc from where a
point was to where it went, with the angle written beside it (`90°`), fading out
over about a second. The arc is drawn for the point that travelled furthest from
the pivot, so the sweep is wide enough to read, and it fades so the result is left
clean. Pressing Tab repeatedly draws each step's arc in turn, which makes a run of
quarter turns easy to follow. It is a working aid like the crossing marks: it is
never written into a PNG.

The pink marker is a **handle**: drag it and the pivot follows, snapping to joints,
endpoints and grid spots as it goes, so a pivot can be moved from one corner to
another and land exactly on the joint rather than near it. A drag that never
moves, or a click on the handle, changes nothing and never turns the piece. The
marker on the *centre* is a readout rather than a handle — the middle of a shape is
exactly where a click to turn it would be aimed, so that click turns the piece
instead of starting a drag.

Arcs need nothing special: a bulge is how much of a circle the arc covers, and
turning an arc does not change that, so a circle stays a circle and a capsule's
round ends stay round. Four quarter turns land back on the starting coordinates to
within a millionth of a millimetre, so a part can be spun round and still be cut
the size it was drawn.

**Esc** releases the selection at any time — the outline stops being orange, and
the next click picks whatever is under the cursor instead of adding to what was
already chosen. It doubles as cancel for a half-drawn line, arc, rectangle or
circle.

## Snapping

Snap targets, in priority order: joints and endpoints, then loose marker points,
then edge midpoints, then arc centres and the board's corners, edge midpoints and
centre, then the grid. The magenta ring shows the target before you click, and
the status bar names it — `joint`, `board`, `midpoint` and so on. Dropping a
segment on a joint reuses that node; that is the weld. Snapping to the board only
sets the coordinate, it does not weld anything.

## Exports

- **SVG** — plain paths, `width`/`height` in mm with a matching `viewBox`, so
  1 unit = 1 mm and printing at 1:1 gives a true paper template.
- **DXF** — ASCII R12 (AC1009), `LINE` / `ARC` / `POINT` entities only, no
  splines, arcs written CCW with start/end angles. Reads into VCarve, Aspire,
  SheetCam, LightBurn, Mach and Fusion. Split onto `OUTSIDE`, `INSIDE` and
  `ENGRAVE` layers named with their cut depths, written in cutting order; marker
  points land on the `POINTS` layer. See [Cut layers](#cut-layers).

  **A DXF is written in the unit on screen.** Switch **units** to inches and the
  file is inches — the coordinates, the layer depths (`OUTSIDE 0.2362in`) and the
  header's `$INSUNITS` / `$MEASUREMENT` all follow, and the status line says which
  it wrote. This matters more than it sounds: a CAM package told nothing about
  units assumes its own, usually inches, so a 300 mm plaque exported as plain
  millimetres arrives 300 inches long. Writing the numbers in the unit the machine
  expects is the only fix that does not depend on the reader honouring a header
  variable that R12 predates. Contrast **SVG**, which declares its own unit in the
  root element and is therefore always millimetres, whatever the panel says.

  **The file starts at the drawing's own lower-left corner.** A CAM that asks
  where to place the drawing — centre, or one of the four corners — then has a box
  with nothing in negative space to drop where it likes, which matters because a
  part drawn on a centred board sits at negative coordinates otherwise. Relative
  positions are untouched, so a nested sheet still arrives as a nested sheet. The
  status line says so: `wrote plaque.dxf (inches, corner at 0,0)`.
- **JSON** — versioned native project format; the board size is kept too.
- **PNG** — raster image of the current view.

The board outline is a construction guide and is deliberately left out of every
export. If you want the board edge cut, trace it with the line tool or a rect.

## Importing an SVG or DXF

**Open** reads a Shapesmith JSON project, and it also brings in geometry from
another program: lettering from Inkscape, a clip-art motif a supplier emailed, an
old DXF from a previous job. The file is judged by what is inside it, not by its
extension, so a `.dxf` that is really a drawing still opens correctly.

What matters about the import is that it is geometry, not a picture: what arrives
is nodes and edges like anything you draw yourself, so the kerf, the crossing
check, mirror, align, the shape library and every export all apply to it with no
second-class treatment. It lands selected and centred on the board, ready to move.

It is exact wherever exactness is possible. A rectangle stays four lines, a
circle stays two arcs, and a circular `A` command in a path comes in as one
editable arc. Only real curves — cubics, quadratics, ellipses — are sampled and
fitted back into lines and arcs, each one fitted on its own between the corners
either side of it, so no corner is ever rounded off in the process.

Scale comes from the file: an SVG's declared width in inches becomes millimetres
through its `viewBox`, and a DXF's `$INSUNITS` is honoured (a drawing marked in
inches is scaled by 25.4). Group transforms — `translate`, `scale`, `rotate`,
`matrix` — are applied down the tree.

Read: SVG `path` (all commands), `rect`, `circle`, `ellipse`, `line`, `polyline`,
`polygon`, and `g` transforms; DXF `LINE`, `ARC`, `CIRCLE`, `LWPOLYLINE` and
old-style `POLYLINE`/`VERTEX`. Anything else is named in the status bar rather
than silently dropped — `imported 42 edges from letters.svg — text, use left
out` — so you know a part of the file did not come through.

The one gap worth knowing: DXF `SPLINE` and `ELLIPSE` entities, and SVG `<text>`,
are not read. Text is what the lettering tool is for; a spline can be saved from
the other program as polylines or arcs and will then import.

## Cutter compensation

A drawing is the line you want cut. A bit of diameter D has its centre D/2 away
from that line, so the file the machine needs is not the file you drew. Set **bit**
in the Cut panel and choose where that centre runs:

- **off** — export the drawn line: the file is the shape, not the toolpath.
- **auto** — keep the part the size you drew. Outer contours move out by the
  radius, holes move in. This is the one you normally want.
- **outside / inside** — force every contour one way, for when you know better
  than the nesting does.

The cut path is drawn dashed in teal over the drawing, and it is what the **SVG**
and **DXF** buttons write — named `...-cut.svg` while compensation is on, so a
compensated file cannot be mistaken for the drawing. The setting is stored in the
project file, so reopening a drawing brings back the bit you set, and the
gallery's SVG and DXF tabs apply it too.

How the path is built: every edge is offset exactly — a line stays a line, an arc
becomes a concentric arc, so a circle stays one circle. A corner the bit turns
*away* from is rounded by an arc of the bit's radius around the vertex, because
that is the path it actually sweeps as it rolls round; a corner it turns *into*
the material is trimmed to the miter where the two offset edges meet. Contours
that do not close are left out and counted (`1 open, left out`) since a cutter
cannot follow them, and a shape too tight for the bit is reported (`1 too tight
for this bit`) instead of being folded into a path that would gouge.

## Corner relief

A round bit cannot cut a square inside corner. It leaves a radius of its own size
in the material there, so a rebate, a slot, or a part that seats into another
comes off the machine and will not assemble — however exact the drawing was. This
is router work; a plasma torch has no such limit.

Set **corners** in the Cut panel and the sharp inside corners get overcut:

- **square** — no relief; the bit leaves its radius in the corner, as before.
- **dogbone** — a circle of the bit's diameter is plunged at the corner, so the
  material that was in the way is gone. The classic fix, and the one to use when
  the mating part comes in from any direction.
- **T-bone** — the same circle shifted one radius along the edge leaving the
  corner, so the relief runs with the cut and a part can slide in from that side.
  Use it where a dogbone's round bite would show on a visible face.

The holes are drawn dashed in teal with the rest of the cut path, counted in the
status line (`4 corners relieved`) and written into the SVG and DXF. They are
part of the cut file, so they survive the gallery's downloads too.

The corners are found where the compensation builds a miter, because that is
exactly where the bit turns into the material and leaves a radius behind. Gentle
joins are left alone — a traced curve arrives as many short segments a couple of
degrees apart, and relieving each of those would stitch scallops along a smooth
edge — so only turns of 15° or more are relieved. Relief needs the cut path on:
with compensation **off** there is no compensated path to add it to, and the
status line says so.

The relief holes are deliberately tangent to the contour they clear, so they are
left out of the crossing check: they cannot be a collision with the path they
belong to.

## Cut preview

**Preview** opens a window with two views of the same job, cut with a bit you
choose. Both read the depths from **Cut layers**, so what you see and what the
DXF says cannot drift apart; the pass selector picks which of the three you are
looking at.

The pass selector also offers **whole job**, which is the point of the window for
a customer: not one operation but the board after all three, each pass cut with
its own bit at its own depth and the passes merged into one surface — deeper wins,
which is what a second pass does on the machine.

The window **opens on a pass that has something in it**. An imported DXF is all
outline, so it opens on the outside pass rather than on an empty engrave view; if
the pass is then moved to an empty one by hand, the canvas says where the drawing
went — `nothing on the engrave pass — the drawing is on outside · pick it in the
pass box` — instead of implying the drawing is empty.

**Plan** is the drawing from above with the material the bit removes shaded in.
The band is exactly as wide as the bit cuts at that depth, rimmed by a slightly
darker edge so a narrow cut still reads as a width rather than a line — a 2 mm
groove on a metre-wide board is only a few pixels. It answers the question a
lettering job always has:

- a 90° V-bit 1 mm deep leaves a **2 mm** groove — on a 1.5 mm letter stroke that
  is the whole stroke, gone;
- the same bit 0.4 mm deep leaves 0.8 mm, and the letters survive;
- a flat 6 mm endmill leaves a 6 mm channel **at any depth**, so it cannot engrave
  letters at all, and the preview shows that before you break a bit or a board;
- a 6 mm ball nose at 1 mm leaves 4.47 mm, wide and shallow.

**3D** is the same pass as a shaded relief, and **you can turn it**: drag to tilt
the board and swing it round, double-click to stand it up straight again. The
status line says where you are (`69° from above, turned 60°`).

The picture is never a snapshot: it repaints from the drawing the moment
anything it depends on changes — a layer depth, a different bit on the pass, the
watermark of a tab — and again when you come back to the window.

It is built from the bit's profile rather than from a mesh. The surface height at
any point depends only on how far that point is from the path, so the whole view
is one distance field; and because an orthographic camera looking at a height
field is a shear of it, tilting is a per-column walk of the board rather than a
renderer. Each column is painted from the near edge outwards, so a sample is only
drawn where it rises above what has already been drawn in front of it — which is
what makes a tilted board read as a solid with walls, floors and rims, and lets
you look into a groove instead of merely at it. V-grooves narrow to nothing along
their length, a ball nose leaves a rounded trough, an endmill leaves a flat
channel with vertical walls, and the lettering reads the way it will in the wood.

**Exaggerate** stretches the relief taller than life, from ×1 to ×10, because a
0.3 mm engraving on a 19 mm board is honest and invisible. It multiplies the
heights and the slopes the light sees — never the depth colours — so the cut is
still coloured by its real depth, and the status line says `depth ×4` whenever it
is not true scale so a screenshot cannot be mistaken for a measurement. Raise it
until the profile reads, then check the real depth in **Plan**.

Past about ×6 a shallow groove becomes a canyon with the same proportions as a
deep one, and its near wall starts to hide its floor — which is what a real
canyon does, and why the slider is a reading aid rather than a magnifying glass.
Each band of a wall is painted as a gradient from the far sample's colour to the
near one's, so a stretched cut still reads as a wall going down rather than as a
flat top.

### Bits by pass

A plaque is rarely one bit: engraving wants a V, the outline wants an endmill.
So the panel has a row per pass — **engrave**, **inside**, **outside** — showing
the cutter and the depth that pass uses. Click a row to say which pass the next
tile assigns to; the row that is outlined is the one being set. Clicking a bit
tile assigns it to that pass and nothing else, so choosing a 3 mm endmill for the
outline cannot quietly change what engraves the lettering.

What each pass uses is stored in the drawing (`cutBits`) and travels with the
JSON, the gallery and the backup, so reopening a job reopens its cutters. An
unassigned pass takes the obvious default — 90° V-bit for engraving, 6 mm
endmill for inside and outside — rather than whatever was clicked last. Removing
a custom bit that a pass was using puts that pass back on its default.

Alongside the rows is the library: six built-in bits — 6 mm and 3 mm endmills,
90° and 60° V-bits, a 6 mm ball nose and a 12 mm bull nose with 3 mm corners —
and any you have saved.

**Save as new bit** takes the bit you are looking at as its starting point: kind,
diameter, and an included angle for a V or a corner radius for a bull nose, plus
a name. A bit you save is assigned to the pass you were pointing at, which is
usually why you made it. Lengths are typed in whichever unit the drawing is
using. Saved bits live in the same browser database as the drawings and shapes,
and the **Remove bit** button arms on first press, like Delete in the gallery.
Built-in bits cannot be removed.

### Save JPG

The header's **Save JPG** writes what is on screen — plan or 3D, one pass or the
whole job — as a JPEG at the canvas's own resolution, ready to mail to a customer.
It always lands a full-quality picture first, so a drag or a slider caught in
flight cannot end up in the file, and the status line says what it wrote and how
big it was (`plate-3d-job.jpg · 51 kB`). The file name carries the drawing, the
view and the pass.

### What it is not

The 3D view shows the board as a slab, not a plane: its near side face hangs down
to the **stock** set in the Layers panel, so a deep outline reads as an edge with
thickness behind it rather than as a cliff into nothing. The underside is never in
view from above, so a cut that goes right through shows as a slot — you cannot see
the hole through the part, which is what looking down at a board on a spoilboard
gives you anyway.

No toolpath, no stepover, no order of cuts, no roughing pass, no stock thickness
check: it is the shape the cutter leaves where the drawing says to cut, which is
the thing a drawing can actually tell you. The turned view is drawn without
anti-aliasing, so its edges are a little hard at full size; while you are dragging
it draws at six tenths of the size, which keeps it up with the mouse. Two paths crossing carve once at the
deeper of the two, which is right for a single pass and wrong for a machine that
would make several. Depth is a single number from the layer — a real V-carve
varies it to keep the groove width constant, and that is a toolpath decision.

## Stock thickness

The **stock** field in the Layers panel says how thick the board is — 19 mm by
default, which is a common 3/4" dress board, and 0 turns it off. It is stored with
the drawing, so a reopened job remembers what it is being cut out of.

Two things follow from it. The cut depths are **checked against it**, in the panel
under the depths and in words you can act on:

- *outside 25 mm is deeper than the 19 mm stock, so it would cut into the table* —
  a profile that goes past the bottom is a spoilboard cut, and on a real machine
  the bit keeps going after the part is free;
- *the outline stops 7 mm short of the bottom, so the part stays held* — useful to
  hear when you meant to cut the part out and forgetful when you did not, which is
  why it is a note rather than a warning.

And the cut preview **stops carving at the stock**: a pass commanded deeper than
the board is drawn to the bottom and no further, the status line says
`stops at the 6 mm stock`, and the 3D view gains a side face of the right
thickness. The file still exports the depth you typed — the drawing is the
record, the preview is the check.

## Holding tabs

Two fields under the depths: **tabs** (how many, spaced evenly) and **width** (how
wide), both stored with the drawing. Zero tabs is the default and means a clean
outline — a file from before this existed never gains gaps by being opened.

To put one somewhere in particular, pick the **Tab** tool (<kbd>H</kbd>) and click
the outline. The click is pulled onto the nearest outside contour, so the tab is on
the line the bit follows and not a millimetre beside it, and the spot is marked on
the canvas as a short bridge with a tick at each end. Click the same tab again and
it goes away; drag it and it **slides along the outline**, round a corner if you
take it there, so a tab that landed badly is moved rather than deleted and
re-clicked. <kbd>Ctrl</kbd>+<kbd>Z</kbd> takes back a placement, a slide or a
removal — a whole slide is one step, however far the tab travelled.

A dragged tab keeps to the line: the pointer is projected onto the nearest outside
contour every frame, so pulling past a corner follows the profile instead of
cutting across the shape. Taking the pointer well off the drawing leaves the tab
where it last was, rather than throwing it onto whatever contour is nearest the
cursor. Placed tabs are
added to the evenly spaced ones rather than replacing them — set `tabs` to 0 and
place them all by hand, or keep the spacing and add one where it landed badly, say
a corner a flush-trim bit cannot reach or a run of long grain worth supporting.

The count and width fields keep the placed tabs: typing a width changes how wide
they are, not where they are. A placed tab is taken at the width field like the
rest, and no gap ever takes more than its share of the contour — one tab on a small
circle is a bridge, not a cut in two.

A tab is a **gap in the outline**, and that is all a 2-D file can honestly say: the
profile stops for 8 mm and starts again, so the part is still attached when the
last pass comes round. The gaps are placed by distance along each outline contour
rather than by corner, so four tabs on a long side and four on a short one still
look deliberate, and a tab that lands on an arc leaves two shorter arcs — never a
polyline. Holes and engraving are never gapped; they are not going anywhere.

The file then carries the outline as a series of pieces instead of one loop (four
tabs on a rectangle: eight segments on the `OUTSIDE` layer). What the machine does
with those pieces is the CAM's business — most stop at the end of each path, which
is what you want; some will need the pieces joined and the tabs made there instead.
**Use one scheme, not both.** And note that a 2-D file has no tab *height*: these
are full-thickness bridges. If you want 2 mm of material left at the bottom, that
is the CAM's tab setting, or a chisel afterwards.

The preview shows them: **Plan** stops the band dead at each tab, and the 3D view
shows the bridges still standing in the channel, because the path really is broken
there. Placed tabs appear in both, counted in the preview status.

Where a tab goes is a decision the file cannot revisit: with the cutter
compensation on, the export projects each placed tab onto the compensated path, so
the gap lands where that path passes rather than exactly under the click. That
distance is half the bit, and the plan view shows the truth of it — check there
before cutting a job whose tabs matter.

## Cut layers

The DXF is written onto three layers instead of one, so the machine gets the three
jobs a plaque really is: the outline that frees the part, the holes inside it, and
the engraving that never goes through.

- **OUTSIDE** — every closed contour that encloses an even number of others: the
  part outlines.
- **INSIDE** — a closed contour inside an odd number of others: holes, cut-outs,
  and any corner relief, which is inside the part that owns the corner.
- **ENGRAVE** — anything that does not close: letters, scribed lines, open motifs.
  A bit follows an open line as drawn, so nothing is offset.

Telling holes from outlines is the same nesting rule the compensation uses, so
the two always agree. Nesting counts, not size: a shape drawn inside a shape is a
hole however big it is, and a shape inside that is an outline again.

Set the depth of each in the **Layers** panel; the values are stored with the
drawing the way the bit is, so reopening a job brings them back. They follow the
unit switch and are written into the layer names — `OUTSIDE 6mm`, `INSIDE 6mm`,
`ENGRAVE 1mm`. DXF has no cut-depth property: depth belongs to the toolpath, not
the drawing, so the only place to put it where your CAM will show it is the name.
In VCarve, Aspire, SheetCam or LightBurn the layer arrives already labelled with
what it was drawn to be cut at, and the toolpath is one field instead of a guess.
Changing a depth is a setting, not an edit: it does not move geometry and does not
use an undo step.

The layers are written **in cutting order** — engrave first, then the holes, then
the outline — because that leaves the part held by the stock for as long as
possible. Plenty of CAM packages import in file order, so the order is the safe
one by default.

With cutter compensation on, the layers describe the **compensated** path: the
outside layer is the bit's centre line round the part, the inside layer round each
hole, and the engraving chains are copied across whole — including the last
segment of a stroke, which is easy to lose when a chain is rebuilt. Marker points
keep their own `POINTS` layer, as they always have.

The SVG stays one flat set of paths: it is a drawing and a preview format, and a
laser or a plotter cuts it as it stands. DXF is the file that carries the job.

## The crossing check

Before anything is exported, the path is checked for places where it runs through
itself. A contour that crosses itself — a bow-tie you built by joining the wrong
corners — or two contours that overlap will cut material the design says should
stay, and CAM software takes the file and machines it anyway. The check marks
each crossing with a red ring on the canvas and reports it in the Cut panel as
`check: 2 contour collisions — marked in red`, with no crossings shown whenever
the path is clear.

What gets checked is what the export contains: the cut path when compensation is
on, the drawn line when it is off, so a bit wide enough to make two neighbouring
parts overlap is caught even though the drawing itself is fine.

**SVG** and **DXF** then ask twice. The first press says what is wrong and where
(`2 contour collisions in the cut path — press SVG again to export anyway`); a
second press within a few seconds writes the file, because the drawing is still
yours to send. The gallery's SVG and DXF downloads follow the same rule.

Engraved strokes are exempt from the self-crossing rule. Lettering crosses
itself by design — an `&` or an `X`, the tail of a `Q` through its own bowl — and
the bit simply follows the line twice, so nothing changes hands. That applies to
a letter that closes as well as one that does not, because the letters are marked
as engraving when they are placed. A stroke laid across a profile that will be
cut free is still reported, because that engraves through the edge of the part.

Shapes welded at a shared node are not crossings: they meet at a point and leave
again, which is how every assembled piece is built. The sampler walks each
contour at about 1.5 mm, arcs included, so a crossing that lands on a round
coordinate is still found; two contours that share a whole edge are treated as
welded rather than overlapping.

When a collision is found, **Nudge apart** under the check note moves a piece out
of the way in one click. It takes the shortest way out — whichever axis and
direction needs the least travel — and leaves the pieces a full bit diameter
apart, so the compensated paths clear as well. The smaller piece of the pair is
the one that moves, unless one of them sits inside the other: a hole or a nested
motif stays in its part, and the piece that ran into it gets out of the way
instead. Pieces move as a body, whole shape at a time, and one undo takes the
whole nudge back.

A contour that crosses itself cannot be fixed by moving it, so the button stays
hidden for those and the marks say where to edit. After nudging, the check runs
again, so a move that pushes a piece into a third one is dealt with in the same
click — up to four rounds, which is enough for an assembly and stops a knot of
overlapping pieces shuffling forever.

## Lettering

Plaques need a name on them, and drawing one letter at a time by hand is the job
this tool is meant to remove. Type the word in the **Text** panel, set the
**size**, then pick **Text** in the Draw panel (or press `Shift+T`, or press
Enter in the box) and click the canvas: the word lands with its left edge and
baseline where you clicked, already selected.

Sizing is the height of a capital, so `size 20` means 20 mm tall capitals whatever
the word or the unit — and the boxes follow the display units, so in inch mode
they read in inches. Every capital is that height, round letters included: the C
and the G are ellipses as tall as the O, not circles tucked in beside it.

**Space** is the gap left between one letter and the next. Left blank it is the
font's own spacing, which grows with the height; a number is exact, in the
display unit, so a word can be opened out to fill a plaque edge or closed up to
sit tight. Both boxes apply to the next click, so to respace a word that is
already on the board, delete it and place it again.

The letters are a **single stroke**: each glyph is the path the bit follows, not
an outline to fill. That makes them engraving, not cutting out — a 3 mm end mill
engraves a 3 mm wide line, and there is nothing to offset or hatch. It also means
they are ordinary geometry once placed: select, move, mirror, rotate, align, type
an X/Y, or save the finished word as a shape in the library.

Letters are marked as engraving as they are placed, closed strokes included — an
O, a Q or the bowl of a B is one closed line, and the rule that a closed contour
is a part profile would put it on the outline layer and cut a 6 mm bit round a
2 mm letter stroke. The mark travels with the stroke through mirroring and
duplicating, and with compensation on the letters stay on their line rather than
being offset (the status line says `2 closed letters, engraved as drawn`). Placing
the word again is what marks it: a word from a drawing made before this existed is
still read as a profile, so re-place it once.

Two consequences worth knowing:

- **Capitals only.** A lowercase letter is drawn as its capital.
- An open stroke has no inside or outside, so the cutter compensation does not
  move it: with the kerf on, the part outline is offset and the letters are
  engraved where they were drawn, in the same file. The status line says
  `2 open, engraved as drawn` so it is clear they were not left out.

The letters are fitted into lines and arcs rather than left as the sampled points
they are drawn from — an O is a handful of arcs, and every curve is inside a
quarter of a millimetre of the shape it should be at any size. The set covers
A–Z, 0–9, space and `. , - ' " ! ? / ( ) : + = & # * °`. Anything else is skipped,
and the status line names it: `"KURT ☃" at 20 mm — no letter for ☃`.

## Shapes of your own

The shape library holds the seven built-in stamps plus anything you keep. Build a
motif on the canvas, select it, type a name under the palette and press **Save**:
the selection is stored as a recipe with its lower-left corner at 0, 0, so it can
be dropped anywhere at any size. Its tile appears after the built-ins, outlined
dashed, and hovering it shows its true size.

Dropping one works exactly like a stamp: pick it, then click to place or drag to
size — the longest side becomes the size you drag, so a tall motif and a wide one
come out the same sort of scale. The measured size includes arc bulges, so a
round-ended piece measures what it will cut.

### The width shapes drop at

The **width** box above the palette is the size a *click* drops at, for the
built-in stamps and your own shapes alike: type `60`, click three times, and three
60 mm wide pieces are on the board at that size rather than 40 mm ones you would
have to resize.

It is the outline's width as measured after the shape is built, not the stamp's
own size parameter — a chevron's size is its half-span, so a width of 60 is
corrected to a 60 mm outline rather than taken literally. For a saved shape that
means the width wins over its longest side, which is the point of typing it.

A drag on the canvas still overrides the box: moving the pointer is how you choose
a size by eye, so the typed width governs only a click. Leave the box empty and
clicks go back to each stamp's own 40 mm. The hint under the canvas names the
number the next click will use, and the width follows the unit box like every
other length field.

**Remove this shape** appears under the palette whenever a shape of yours is
active, and asks for a second click. Removing it leaves the drawings that used it
untouched — only the palette entry goes.

## Gallery

**Save** keeps the drawing in the browser — the project JSON plus a vector
thumbnail — and **Gallery** lists what is saved, newest first. Click a tile to
select it, **Open** loads it back for editing, **Rename** changes the stored name
(and the drawing's own name when it is the one open), and **Delete** asks for a
second click before it removes anything.

Every saved drawing has four tabs, all generated from the stored JSON so none of
them can go stale next to a drawing edited since:

- **SVG** — the same text the SVG export writes.
- **DXF** — ASCII R12 for CAM.
- **JSON** — the project file, exactly as saved.
- **PNG** — rasterised when you open the tab, on white paper, so it can go into a
  quote or a build sheet.

**Download** saves whichever tab you are looking at, under the drawing's name.

Saving again overwrites the entry that is open, the way Save usually works;
**New**, **Example** and opening a `.json` from disk start a fresh entry; an SVG
or DXF import joins the drawing you have open instead. While the panel is open the
canvas shortcuts are disabled, so a stray key cannot change the drawing behind it.

### Backing the whole gallery up

Because the gallery lives in this browser and nowhere else, **Back up…** in its
header writes everything saved into one file —
`shapesmith-gallery-2026-10-30.json`. It holds each drawing's project JSON
exactly as it is stored, plus the **shape library**: the shapes you saved yourself,
as recipes, with their arcs. A drawing full of a shape you invented is no use on
another machine without the shape, and both live in the same database, so one
file carries both. Thumbnails are left out — they are drawn from the JSON on the
way back in, so a restored tile can never disagree with its own drawing. Three
drawings of ordinary plaques and one saved shape come to about 13 KB.

**Restore…** reads the file and **shows what is in it before anything is
written**: the drawings and shapes it would add, each with its picture and named,
with a count of entries already saved and records it could not read. A drawing's
picture is the same one its gallery tile shows; a shape is drawn the way its
palette tile is, so a wide plaque reads as its silhouette even in a short row.

**Every row has a tick box**, ticked by default, and the whole row is the label —
clicking the picture or the name ticks it just as well as the box. Untick what you
do not want and the button counts what is left: `Restore 2 of 3`, or `Restore 3
items` when the whole file is ticked. Unticked entries are **never written at all**
— they cannot replace something already stored — and the status bar says so after
(`restored 2 drawings, 1 left unticked`). With nothing ticked the button is
disabled, and an unticked row fades so the list reads as the shortlist it now is. **Restore N items** writes them;
**Cancel**, Escape or closing the gallery leaves everything exactly as it was, and
a file with nothing new in it cannot be confirmed at all. The rules it follows:

- Anything whose id is **already stored is skipped, not overwritten** — restoring
  the same file twice adds nothing, and an old backup cannot replace a drawing or
  shape changed since it was taken.
- A shape's size is **measured from its geometry** rather than believed, so a
  hand-edited width cannot make it drop at the wrong scale.
- A record that will not parse, or a shape with a point or edge index out of
  range, is **counted and dropped** — one damaged entry does not cost you the rest
  of the file, and half a shape is worse than a missing one.
- A file that is not a backup — a plain drawing JSON, say — is refused with a
  message rather than half-imported.
- A backup from a newer version is refused; an older one is read, including one
  taken before shapes were included. A backup holding shapes but no drawings is
  fine too.

After confirming, the status bar reports what happened (`restored 1 shape, 3
already saved`), restored drawings appear at the top of the list, newest first,
named as they were, and restored shapes are already in the **Shape library** when
you close the dialog. This is the file to keep beside your project files, put on a USB
stick, or copy to the workshop laptop — and the one thing worth taking before
clearing site data or switching browsers.

## Autosave

The drawing is kept as you work, without being asked. Every change settles for a
tenth of a second and is then written to the browser's own storage — the same
project JSON the export writes, so geometry, board, bit, cut layers and reference
image all come back — and the tab closing, hiding or navigating away writes once
more on the way out. Open the app again after a crash, a flat battery or a closed
lid and the canvas comes back with the drawing on it, and the status bar says so:
`restored your drawing from 4 minutes ago`.

It is one slot, not a gallery entry: the canvas you were working on, replaced on
every edit, never accumulating versions. **Save** is still how you keep a drawing
you mean to come back to, and the autosave is happy to sit under it — restoring
then saving simply keeps a second copy under its own name.

A few deliberate choices:

- **IndexedDB**, not `localStorage`, for the same reason the gallery uses it: a
  referenced photograph is megabytes, past anything `localStorage` will hold.
- **The restore happens before the first save.** Otherwise the empty starting page
  would be written first and overwrite the very drawing being restored.
- **An empty page is not restored.** If you cleared the canvas or pressed **New**,
  starting blank next time is what you asked for; a drawing with geometry, or
  even just a board or a reference image on it, is restored.
- **Nothing is written if storage refuses.** A blocked or full database leaves the
  drawing on screen untouched — autosave is a convenience and never a way to lose
  the thing you are working on.

## Layout

```
src/geom/       pure geometry, no DOM — the testable core
  types.ts      node/edge/document types
  arc.ts        bulge math, arc from 3 points, hit distance, bounds
  doc.ts        weld, delete, mirror, copy, bounds, recipes
  offset.ts     cutter compensation: exact edge offsets, round and miter joins
  relief.ts     corner relief: which corners need a dogbone, and the holes themselves
  bit.ts        bit profiles: cut width at a depth, cut depth at a distance
  heightfield.ts  the carved surface: distance field, then heights
  reliefview.ts the tilted relief: shading, and an orbitable projection
  font.ts       single-stroke lettering: the glyphs, and laying a word out
  fit.ts        greedy line-and-arc fitting, for clean curves at few segments
  sketch.ts     reading a rough stroke: circle, rectangle, line, or smoothed path
  layers.ts     which operation each contour belongs to, its depth, stock checks
  tabs.ts       holding tabs: where the gaps go by distance, and the pieces left
  validate.ts   the crossing check: sample the contours, find self-crossings
  anchors.ts    snap targets and hit testing
  library.ts    shape palette recipes, saved-shape scaling, clipboard conversion
  export.ts     SVG, DXF, JSON writers
  import.ts     SVG and DXF readers, into the same nodes and edges
src/app/        canvas editor
  editor.ts     tools, input, selection, undo, commands
  render.ts     grid, axes, nodes, edges, preview, snap indicator
  units.ts      mm/inch conversion, fraction formatting, grid steps
src/geom/trace.ts  image tracing: threshold, thin, contour, fit lines and arcs
  gallery.ts    drawings kept in the browser (IndexedDB), thumbnails, rasterising,
                and the one-file backup of the gallery and shape library
  gallery-panel.ts  the gallery dialog
  shapes.ts     your own shapes: saved, listed, removed
  autosave.ts   the drawing being worked on, kept as it changes
  bits.ts       saved bit profiles, and which one was used last
  preview.ts    the cut preview window: plan bands, shaded relief, bit library
  about.ts      the build panel: stamp, date, what changed, copy and report
  build-notes.ts  the hand-written notes, one entry per version
  report.ts     the problem report: address, subject, body and its mailto: URL
  db.ts         one IndexedDB database for drawings, shapes and the autosave slot
src/main.ts     toolbar, palette and status wiring
scripts/
  bundle.mjs    the build folded into one file, plus the quick-start sheet
  quick-start.html  the printable one-pager that ships beside it
```

The geometry core has no browser dependencies, which is why the tricky parts
(welding, mirroring, arc maths, file writing) are covered by unit tests.

## What comes next, in order

The machining and input side is the useful order, not the tidy one:

1. **Import** — done: SVG and DXF in as editable geometry.
2. **Inside-corner relief** — done: dogbone and T-bone, sized to the bit.
3. **Lettering** — done: type a word, set the cap height, click to place it.
4. **A size readout and a measure tool** — done: the width × height under the
   selection, and the distance between two points on the canvas.
5. **Sketch recognition** — done: draw roughly, get a clean circle, rectangle or
   straight line back, or a smoothed path when it was none of those.
6. **Cut layers per operation** — done: outside, inside and engrave on separate
   DXF layers named with their depths, written in cutting order.
7. **Autosave** — done: the drawing kept as you work, restored after a crash or a
   closed lid.
8. **Gallery backup** — done: every saved drawing and every saved shape in one
   JSON file, restored from it without overwriting anything newer.
9. **Bit profiles and a cut preview** — done: saved cutter shapes, a plan view of
   the band each path removes and a shaded 3D relief, both at the layer depths.
10. **Exact sizes** — done: type the selection's width and height, or a single
    line's length and angle, and the geometry takes that size.

Not planned: G-code output (your CAM does toolpaths better, and duplicating that
invites disagreement about what a file means), and anything for a phone screen.
