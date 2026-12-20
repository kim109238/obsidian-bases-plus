# Bases Plus

Keeps the basics of Obsidian's Bases views and adds the views you need, so you can use Bases to the full.

- Keeps the built-in Bases behavior as much as possible and only fills in the missing pieces
- Makes table, timeline, calendar, graph and kanban fully workable in Bases

[한국어](README.ko.md) — the Korean page is the primary document; this page follows it

## Install

- Community plugins: search for `Bases Plus` in Obsidian's community plugin browser and install it
- Manual: copy `main.js`, `manifest.json` and `styles.css` from a release into `.obsidian/plugins/bases-plus/` in your vault, then restart Obsidian
- Then open a base and pick one of the `Plus …` view types. The Bases core plugin must be enabled.

## Shared

- Open targets: modal · new tab · new window
  - Pick the default in settings
  - A modal can promote itself to a new tab or window
  - The modal shows the note's own header: more options menu, editable title, reading view toggle
- Right-click: `Open with Bases Plus`
  - Enable it in settings
  - The same item is available on the built-in Bases views too
- Groups: table · timeline · kanban
  - Drag an item onto another group to move it there
    - Its property or tags change, or the file moves into that group's folder
  - The group `+` button adds a new item to that group
    - In the table and timeline, choose a new note or a new canvas
  - `Group target property` appears only when the `Group by` property can't be written to, such as a formula
    - Pick a note property, the folder or tags to write instead
    - With the folder, items go to the folder where that group's notes live
  - The button at the left end of the header row collapses all groups; press it again to expand them all
    - In the table and timeline
- Colors: timeline · calendar
  - Pick a default color, or any color for a value
- In progress: timeline · calendar
  - Set `In progress property` and `In progress value` to draw items with no end date up to today
- Edit in place: calendar · kanban
  - Text and number properties in an item can be edited right there too
  - `Editable property` follows the value: a checkbox toggles with a click, anything else is picked from a list or typed in
- View options: all five views group them into collapsible sections such as `Display` and `Items`

## The five views

### Plus table

- Collapsible groups, manual ordering, whole-table paging, per-group paging
- Drag column headers to reorder columns
- Column widths fit their content, and the last column fills the view
- List values: pick from values already used in your vault, double-click to edit
- Drag list values and tags to reorder them
- Edit date cells in place, like the built-in table

![Plus table view showing notes in a table](images/table-en.png)

### Plus timeline

- Timeline with a table pane, timeline properties, colors by status
- Adjustable zoom
- Weekends and week boundaries marked at day zoom
- `Show outlinks` and `Show backlinks`: notes an item links to, or notes linking to it, appear as foldable rows under it — edit their properties and move their bars like any row
- `Bar label 1`, `2`, `3`: pick properties to show on a bar, joined in order
- When the left pane is narrow, scroll it sideways to see its property columns
- Opens with today in the middle
- Scroll the dates to either end and they go on, a screen at a time

![Plus timeline view showing periods as horizontal bars](images/timeline-en.png)

### Plus calendar

- Title options: a checkbox or any property in front, a status picker behind
- Property chips and tasks on the calendar
- Show files, tasks or both
- Tasks sit on their done (✅) or cancelled (❌) date, otherwise on their due (📅) date
- An open task that also has a start (🛫) date spans from its start to its due date
- Within a day, open items sit above finished ones
- `Note name on tasks`: show the note's name after each task
- `Completed tasks from start`: a done task that has a start (🛫) date also spans from its start to its done date (off by default)
- `Overdue tasks` button at the right of the header: a list of tasks past their due date — click one to open its note
- Drag an item by its title to move its dates, start and end together

![Plus calendar view showing notes on a calendar](images/calendar-en.png)

### Plus graph

- X-axis windowing, series from visible properties, legend show/hide
- Y-axis range: From zero, Fit to data or Set manually
- Adjustable plot height

![Plus graph view showing numeric properties as lines](images/graph-en.png)

### Plus kanban

- One column per group; choose `Group by` in the toolbar
- Drag a card to another column to change its value, or within a column to reorder it
- Paging per column
- Drag column headers to reorder columns
  - To undo, right-click a column header and choose `Reset to toolbar order`
- Drag the gap between columns to resize all columns
- The palette button in a column header colors the column, and its cards follow that color
- Cards share the calendar's property display and `Editing` options
- `Title lines`: One line, Two lines or Full title
- `Card height`: Compact, Medium or Large

![Plus kanban view showing notes as cards in columns](images/kanban-en.png)

## Feedback

- Report problems or ideas via [GitHub issues](https://github.com/kim109238/obsidian-bases-plus/issues) or email (kim109238@gmail.com)
- The plugin is maintained once a month, or whenever needed

## Data and network

- Collects nothing and never connects to the internet
- Everything happens inside your vault — and there are no ads

## License

[MIT](LICENSE)
