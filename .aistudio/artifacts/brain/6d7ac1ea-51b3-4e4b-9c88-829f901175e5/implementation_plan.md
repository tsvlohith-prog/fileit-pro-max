# Mobile Word Reader, File Actions & Viewer Redesign

This plan fixes clipped and hard-to-scroll Word documents on phone screens, reorganizes the crowded 3-dot file actions into a calm mobile bottom sheet and grouped desktop menu, and removes nested scrollbars so viewing any file feels natural and effortless.

## User Review & Critical Decisions

> [!IMPORTANT]
> All three core UX directions below were confirmed in Phase 1 and drive the entire redesign.

- **Confirmed — Phone Word layout**: Keep **full faithful page size with smooth horizontal scroll** on phones (preserving exact Word margins, tables, images, and equations while fixing the left-edge clipping bug).
- **Confirmed — 3-dot file menu**: Use a **thumb-friendly bottom sheet on phones** and a **clean, grouped dropdown menu on desktop**, preserving every existing action without visual clutter or duplicates.
- **Confirmed — File viewer layout**: Use a **centered card viewer with a single smooth vertical page scroll** (removing inner trapped scrollbars and simplifying stacked toolbars).
- **Confirmed — Opening a file**: **Double-tap (2 taps) on a file card** opens it in the viewer on both phones and desktop (a single tap gives subtle selection feedback so scrolling never opens files accidentally; the *View* button/tile still opens in one tap for convenience).
- **Default — Outline on phones**: Make the Word document Outline accessible as a slide-up sheet on phones instead of hiding it completely below tablet width.
- **Default — Touch controls in Fullscreen**: Keep top navigation controls calmly accessible on touch devices without aggressively auto-hiding or duplicating Exit buttons.

---

## 1. Overview & Core Concept

- **What It Does**: Delivers three connected improvements across Fileit's reading and file-management experience:
  1. Accurate full-page Word rendering on narrow screens with true edge-to-edge horizontal scrolling, crisp MathML/OMML equations, and a compact mobile toolbar.
  2. A calm, categorized action menu for files—presented as a swipeable bottom sheet on phones and a tidy grouped menu on desktop—so users find common actions immediately without scanning a rainbow list of 13 rows.
  3. A streamlined centered file viewer where the entire browser page scrolls smoothly as one surface, paired with a cleaner, less cramped fullscreen theater mode.
- **Target Audience / Persona**: Anyone opening, studying, or managing documents (especially dense Word question banks, formatted reports, and equation-heavy PDFs/DOCX files) from a smartphone or desktop browser.
- **Key Value**: Eliminates left-edge clipping, double scrollbars, multi-row wrapped toolbars, and decision fatigue inside the file menu—making reading and managing files effortless on every screen size.

---

## 2. User Experience & Visual Design

### Key User Flows

1. **Reading a Word document on a phone**:
   - User opens a `.docx` file and sees the full-size faithful page starting cleanly at the **left margin** (never pushed off-screen or cropped).
   - User pans horizontally across wide tables, equations, or margins with inertial touch scrolling, and scrolls smoothly **down the browser page** to move from Page 1 to Page 2, 3, 4 without hitting an inner scroll trap.
   - A compact single-row toolbar offers the **Page | Reader** switch, **Zoom**, expandable **Search**, and a **More** trigger (Outline, Copy Text, Print, Fullscreen). Switching to **Reader** instantly reflows text and equations to phone width.
2. **Opening a file (2 taps) & using the 3-dot menu**:
   - **Double-tap on the file card**: First tap subtly highlights the card so accidental brush-taps while scrolling never launch a file. A quick second tap anywhere on the card body opens the file smoothly in the centered viewer (without triggering browser zoom). On desktop, double-click works the exact same way, and the inline *View* button / bottom-sheet *View* tile still opens directly.
   - **On phones**: A rounded bottom sheet slides up with a grab handle, a quiet file summary header (icon, truncated name, type and size), a **4-tile quick-action row** (*View*, *Download*, *Copy Link*, *Share*), and logically grouped rows (*Workspace*, *Security & Timing*, *Organize*, and a separated *Delete* row). Every row meets a **44px minimum touch height**.
   - **On desktop**: A compact grouped dropdown opens without repeating the inline *Copy Link*, *View*, and *Download* buttons already visible on the card, using neutral icons, hairline separators, and subtle section labels (*Workspace*, *Security & Timing*, *Organize*, *Delete*).
3. **Viewing any file & entering Fullscreen**:
   - On the centered viewer page, the sticky top bar stays slim (**56px**, well within the 15% mobile sticky cap): *Back*, truncated file title + metadata, *Fullscreen*, *Download*, and a compact *More* menu (*Share*, *Copy Link*, *Convert Format*).
   - The preview card expands vertically with its content so there is **one smooth vertical scrollbar** on the page.
   - Entering **Fullscreen** replaces stacked floating bars with one slim top bar (no duplicate *Close Theater* footer on mobile), safe-area padding for notched phones, and a clean pane switcher when comparing two files side-by-side on narrow screens.

### Visual Identity & Theme

- **Aesthetic Direction**: Calm, utilitarian document studio—matching Fileit's existing cool neutral light and deep slate dark theme with zero flashy clutter.
- **Color Palette & Mood**: Uses existing semantic tokens (`--background`, `--card`, `--secondary`, `--border`, `--foreground`, `--muted-foreground`, `--primary`, `--destructive`). Removes the distracting multi-colored text inside the 3-dot menu (purple, green, bright blue) so only *active states* use `--primary` and *Delete File* uses `--destructive`.
- **Typography & Hierarchy**: Preserves `Plus Jakarta Sans` for UI labels and `JetBrains Mono` with `tabular-nums` for metadata (`DOCX · 1,240 words · 5 eq`), keeping static metadata as unboxed text separated by middle dots (`·`).
- **Component Styling & Layout**:
  - Single-elevation centered card surface (`rounded-2xl`, subtle hairline `--border`, `max-w-5xl` on desktop, compact `px-2 sm:px-4` breathing room on phones).
  - Mobile bottom sheet follows touch ergonomics (`rounded-t-3xl`, top drag handle, `min-h-[44px]` rows, safe-area bottom inset).
  - Zero-pill static metadata and single-line controls (`whitespace-nowrap shrink-0` with truncation where needed).

### Interactive Feedback & Motion

- **Clear first-tap selection cue**: First tap applies a gentle border/surface highlight that auto-clears after a moment (or when another card is tapped), giving unmistakable feedback that a second tap opens the file.
- Bottom sheet slides in smoothly with native swipe-to-dismiss; desktop menu settles in under 150ms.
- Search toggle inside the Word toolbar opens cleanly without shifting document width or breaking alignment.
- Clear active states on `Page | Reader`, zoom reset feedback, copy-link confirmation, and inline empty/error retry states.
- Fullscreen controls stay calmly visible on touch devices instead of abruptly vanishing mid-scroll.

---

## 3. Key Product Decisions & Trade-Offs

- **True Left-Aligned Horizontal Scroll Stage (No Flex Centering Clip)**:
  - *Chosen Approach*: Size the Word page wrapper to its natural rendered width with `min-width: 100%` and symmetric padding inside a dedicated horizontal-scroll viewport (`overflow-x: auto`, touch momentum).
  - *Why*: CSS flex centering clips the left side of any child wider than a phone screen, making the left margin completely unreachable. Measuring natural width fixes left-edge clipping while keeping pages centered on wide desktop monitors.
  - *Alternatives Considered*: Auto-shrinking pages to phone width (passed over because user chose full page size with horizontal scroll).
- **Single Vertical Page Scroll vs. Trapped Preview Box**:
  - *Chosen Approach*: Give the Word viewer an inline/page-flow mode (default on the centered viewer page) with no `max-h-[75vh]` vertical cap, while keeping internal scroll containment strictly inside Fullscreen or Split-Screen panes.
  - *Why*: Eliminates double scrollbars when reading multi-page documents on phones and desktops, making trackpad and thumb scrolling effortless.
  - *Alternatives Considered*: Keeping a fixed-height inner box (passed over per user feedback that viewing is difficult and preference for single smooth page scroll).
- **Unified Action Definition for Bottom Sheet & Desktop Dropdown**:
  - *Chosen Approach*: Define the file actions once as structured groups (*Quick*, *Workspace*, *Security & Timing*, *Organize*, *Danger*) and render them either inside a bottom sheet (phones) or a grouped dropdown (desktop).
  - *Why*: Guarantees zero feature loss and zero drift between mobile and desktop menus, while fixing the cramped ungrouped list and removing duplicate colors and redundant items.
  - *Alternatives Considered*: Collapsing items into nested submenus (extra taps) or keeping a single long dropdown (hard to reach on phones).
- **Calm, Plain-Language Labels**:
  - *Chosen Approach*: Keep labels short and recognizable (*Convert Format*, *Split Screen*, *Password Lock*, *Dissolve Timer*, *Move to Folder*, *Delete File*).
  - *Why*: Easier to scan quickly on both small and large screens.
- **Responsive Split Screen on Phones**:
  - *Chosen Approach*: Keep side-by-side resizable panes on tablets/desktops (`md+`), and use a clean *Primary | Split* tab switch on narrow phones when two files are open.
  - *Why*: Splitting a 375px screen into two columns makes both documents unreadable.
- **Explicit 2-Tap File Opening (Touch-Safe Double Tap)**:
  - *Chosen Approach*: Track tap timing (`<= 350ms`) and minimal finger movement on the card body alongside desktop double-click, with `touch-action: manipulation` to stop browsers from zooming on rapid taps. Exclude action buttons, lock triggers, and the 3-dot button from the double-tap target.
  - *Why*: Prevents accidental file opens while scrolling on phones while honoring the exact 2-tap gesture reliably across iOS and Android (where native browser double-click events can be inconsistent).
  - *Alternatives Considered*: Relying only on native `dblclick` (unreliable on touchscreens and triggers zoom) or single-tap card opening (conflicts with accidental taps and requested 2-tap behavior).

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Component Diagram

```text
┌──────────────────────────────────────────────────────────────────────┐
│                           Fileit Client UI                           │
└──────────────────────────────────────────────────────────────────────┘
        │                                       │
        ▼                                       ▼
┌────────────────────────────┐      ┌──────────────────────────────────┐
│     File Card Actions      │      │     File Viewer Surfaces         │
│  (Structured Action List)  │      │  • Centered View Page            │
└────────────────────────────┘      │  • Share Preview Modal           │
   │                    │           │  • Fullscreen Theater Mode       │
   ▼                    ▼           └──────────────────────────────────┘
┌─────────────┐  ┌───────────────┐              │
│ Mobile      │  │ Desktop       │              ▼
│ BottomSheet │  │ Grouped Menu  │  ┌──────────────────────────────────┐
│ (vaul)      │  │ (Dropdown)    │  │   Universal Preview Router       │
└─────────────┘  └───────────────┘  │   • Inline Page-Flow Mode        │
   │ Quick 4-up    │ Secondary      │   • Contained Pane Mode          │
   │ + Grouped     │ Groups Only    └──────────────────────────────────┘
   │ ≥44px Rows    │ (No Dupes)                 │
   ▼               ▼                            ▼
┌────────────────────────────────┐  ┌──────────────────────────────────┐
│ Existing Action Dialogs        │  │   Word Studio Reader             │
│ Split, Share, Password Lock,   │  │   • Faithful Page (full width +  │
│ Convert, Timer, Move, Delete   │  │     clip-free horizontal scroll) │
└────────────────────────────────┘  │   • Zoom spacer (no empty gaps)  │
                                    │   • Clean Reader + MathML/OMML   │
                                    │   • Mobile Outline Sheet         │
                                    │   • Collapsible Search Row       │
                                    └──────────────────────────────────┘
```

### Data Model & State

- **No backend or database changes**: All existing API routes, unlock tokens, password protection, download endpoints, and file records remain untouched.
- **UI Presentation States**:
  - Action menu open state + responsive breakpoint (`isMobile`) selecting the bottom sheet vs. grouped desktop dropdown.
  - Word viewer `layoutMode` (`"page-flow"` default on `/view`, `"contained"` inside Fullscreen/Split panes), `showSearch` toggle on mobile, `showOutline` (sidebar on desktop, bottom sheet on mobile), and `zoom` with accurate scaled wrapper sizing so scaled pages never create phantom vertical whitespace or left-edge clipping.
  - Fullscreen mobile pane selector (`"primary" | "split"`) active only when a split-screen file is loaded on narrow viewports.
  - Compact top-bar overflow menu on the viewer page for secondary actions (*Share*, *Copy Link*, *Convert Format*).

### Interactive Component & State Mapping

- **File Card 2-Tap Handler & Actions Menu**:
  - First tap on the card body marks the card as briefly selected/armed; a second tap within `350ms` (with minimal pointer travel, excluding action buttons and lock controls) navigates to `/view/:id`. Native double-click mirrors this on desktop, and `touch-action: manipulation` prevents mobile zoom interference.
  - Opening the 3-dot trigger renders the shared grouped action model. Choosing *View* navigates to `/view/:id`; *Download*, *Copy Link*, *Star*, and *Open Share Page* execute immediately and dismiss; *Open Split Screen*, *Share to Apps*, *Convert Format*, *Password Lock*, *Dissolve Timer*, *Move to Folder*, and *Delete File* open their existing dialogs or handlers cleanly after dismissing the sheet/menu.
- **Word Studio Reader**:
  - Horizontal scroll stage calculates/respects the page's natural rendered width so left and right page margins are both reachable on phones, and switching between *Page* and *Reader* reuses the cached buffer for instant toggling.
  - Zoom controls adjust both visual scale and scroll container dimensions symmetrically (preventing empty bottom gaps below zoomed-out pages and preserving full left-to-right panning when zoomed in).
  - Compact mobile header keeps core controls on one row; tapping the Search icon reveals the search bar, and tapping *More* opens Outline (slide-up sheet on mobile), Copy Text, Print, and Fullscreen.
- **Centered Viewer & Fullscreen Mode**:
  - Removing `max-h-[75vh]` in `page-flow` mode lets the browser document scroll naturally from top to bottom with a single scrollbar.
  - Tapping the file title card area on `/files` or the *View* tile in the bottom sheet navigates straight to the viewer with clean mobile padding.
  - Fullscreen removes redundant floating footer bars on mobile, keeps the close button reliably reachable on touch devices, and avoids double horizontal padding around the document stage.

### Key Sequences & Verification Focus

- Verify on **390×844 mobile** and **1440×900 desktop** viewports using live checks:
  - Word `.docx` page starts cleanly at left margin (no negative/clipped offset), scrolls horizontally end-to-end, scrolls vertically with a single page scrollbar on `/view`, and displays equations crisply in both Page and Reader modes.
  - Single tap on a file card selects/highlights it without navigating; double-tap (within 350ms) on mobile and double-click on desktop open `/view/:id` reliably without triggering browser zoom, while tapping the 3-dot button or lock badge never triggers double-tap open.
  - 3-dot menu opens as a swipeable bottom sheet on phones with ≥44px rows and clean neutral grouping, and as a compact grouped dropdown on desktop with zero duplicate inline items and all existing actions functional.
  - Viewer header stays single-line and slim on phones, and Fullscreen remains comfortable with zero stacked bar clutter and working Split Screen switching.
