# Panelbook 0.6.0-beta.1

The redesigned workspace is available on the **beta** channel. Hosted users can
use `compose.beta.yaml` or switch their existing image to
`ghcr.io/chasemsutton/panelbook:beta` and redeploy. See
[beta deployment and rollback](README-HOSTING.md#beta-channel). Stable remains
0.5.0.11; the portable download links below refer to that stable release.

Panelbook stores electrical panel directories in a local SQLite database and opens its interface in a browser. Version 0.5.0.11 shows circuits and outlets / switches as compact cards on phones; tap the pencil to edit one, or tap an outlet / switch to read its full location. Protective devices can select the circuit breaker, an endpoint on the same circuit, or a custom endpoint group. Selected devices supply their current reset location, with an optional override. Circuit detail views include dated mapping verification and searchable protection records. Panel directories and detail tables retain their full-width paper layout when printed from a phone. The breaker map, circuits, and outlets have separate tabs. Select the home or panel name to switch panels. Circuit and outlet / switch searches can cover the current panel, its panel tree, or the whole home, and ignore capitalization and whitespace. Registration is open by default; the super admin can require setup codes. Separate Windows portable and Proxmox server packages include account sharing with viewer or editor access.

## Windows portable app

1. Download `Panelbook-Portable-v0.5.0.11.zip` from the [0.5.0.11 release](https://github.com/chasemsutton/panelbook/releases/tag/v0.5.0.11) and extract it to a folder you can keep.
2. Double-click **`Panelbook.exe`** at the top level. It starts the local server without a console window and opens `http://127.0.0.1:8765/` in your usual browser. Pin `Panelbook.exe` to the taskbar if you want a one-click launcher. Clicking it again while the server is running opens the page in your browser.
3. Choose **Continue locally without a login** to use Panelbook only from this machine, or create a login for accounts and sharing. When creating a login, the setup code is filled automatically when the launcher opens the page.

The folder layout is:

```text
Panelbook.exe          ← run this; icon is built in
README.md
program/
  Panelbook.cmd        ← fallback for source/development use
  PanelbookServer.exe
  panelbook.html
  app.js
  styles.css
  update-portable.ps1
data/                  ← created on first launch
  panelbook.sqlite3
```

Homes are stored in `data/panelbook.sqlite3` beside the launcher. Keep `data/` when moving the app and back it up regularly. A local-only workspace opens automatically at the local address and is unavailable from other machines. Choose **Create login** in the app to add a username and password later; your homes and panels stay in place. Panelbook works offline after installation; checking for updates needs GitHub access.

In a local-only workspace, **Close server when all tabs close** is on by default. A short delay lets page reloads reconnect; if the browser exits without sending a close event, the server stops after its tab heartbeat expires (about three minutes). You can turn the setting off, and that choice persists across launches. On the first launch after upgrading an existing local workspace, 0.5.0.1 turns the setting on once; later choices persist. The setting is removed when you create a login.

The local administrator's **Check for updates** button downloads a newer portable release, checks its SHA-256 digest, replaces app files, and restarts Panelbook. The open browser tab reloads when the new server is ready. It preserves the database in `data/`. If copying or startup fails, the helper restores and restarts the previous app, and writes details to `data/updater.log`. Hosted installations are updated by redeploying the server.

**Moving from 0.4.x:** Version 0.5 changed the Windows executable layout. Extract 0.5.0.11 to a new folder and run the top-level `Panelbook.exe`. The old GUI updater is not used for this move. Export your homes as JSON in the old version and import them in 0.5.0.11 if you want to move data. Keep your old folder until you have checked the import.

**Moving from 0.5.0 to 0.5.0.1:** The 0.5.0 updater only recognizes three-part version tags, so it cannot discover `0.5.0.1`. Close Panelbook, extract the new portable ZIP, and copy your `data/` folder into the new folder. Run the new top-level `Panelbook.exe`. Future four-part version updates can use the GUI button.

`program/Panelbook.cmd` also runs the source version if Python 3.11 or newer is installed and `program/PanelbookServer.exe` is absent. In that mode, start it with `python program/server.py` or the CMD fallback; app updates are done with Git or a new source archive. The portable launcher writes server output to `data/server.stdout.log` and errors to `data/server.stderr.log`.

## Importing 0.1.4 data

In 0.1.4, choose **Export JSON → Everything** in the browser where your old data appears. Then open 0.5.0.11 and choose **Import JSON**. It accepts version 4 exports of an individual panel, a home, or everything. Imported homes are added to the workspace; existing homes remain available. A panel export can be added or used to replace a panel.

If you cannot open the old app, open its original `panelbook.html` at the same path in the same browser to recover its browser storage. Opening the new HTML file with `file://` offers **Export data from this browser** when version 4 data is available for that file's origin. Export before moving or deleting the old files. The 0.5.0.11 server does not automatically read browser storage.

## Accounts and sharing

The first login is the super admin. In **Admin settings**, they can assign or remove ordinary admins. Admins can create and delete standard users, reset their passwords, and make one-time or unlimited-use setup codes. New users can choose **Create account** on the sign-in page and set their own password without a code by default. The super admin can turn on **Require a setup code for new accounts** in **Admin settings**. One-time codes are consumed after successful registration; unlimited-use codes work until revoked. Local-only workspaces can use these features after choosing **Create login**. Use **Share home** to give a user editor or viewer access. Users can change their passwords with **Password**. Search circuits or outlets / switches above each table; choose **All fields** or a specific column, then choose this panel, its full panel tree, or every panel in the selected home. Searches ignore capitalization and whitespace. Open a matching panel to edit its records. A home's owner can delete it with **Delete home**, and a user it is shared with can choose **Leave home**. An editor can change a shared home's panels; a viewer can read, print, and export them. The owner controls sharing. Each account also starts with its own home. Changes made in another browser appear by themselves within a few seconds. If two people edit at once, both sets of changes are kept; where they changed the same detail, the last one saved wins.

If the administrator forgets their password, open a Command Prompt in the `program` folder and run `PanelbookServer.exe --reset-password USERNAME`, then enter a new password. For the hosted server, see [Reset a forgotten password](README-HOSTING.md#reset-a-forgotten-password).

## Home server

For Arcane, paste `compose.yaml` into a project; it pulls the hosted image without a Dockerfile. The older `compose.pull.yaml` works the same way. For a source build, use `compose.build.yaml` and download `Panelbook-Server-v0.5.0.11.zip` from the [0.5.0.11 release](https://github.com/chasemsutton/panelbook/releases/tag/v0.5.0.11). Follow [README-HOSTING.md](README-HOSTING.md) for Proxmox, Docker Compose, LAN HTTP or HTTPS proxy access, firewall access, backups, and updates. The database lives in the Docker named volume `panelbook-data` on the VM.

The app has account passwords, session cookies, roles, and CSRF protection. HTTPS mode adds the `Secure` cookie attribute. For access from outside your home network, use HTTPS and restrict direct access to the backend port to your NGINX machine.

## Mapping rooms and outlets in the updated source version

- The **Rooms** tab has a card for each room. **Add room** starts a plan from a rectangle, an L-shape or your own walls. A rough size is fine.
- In a room, **Edit room** changes the walls, doors, windows and counters. **Select** moves things and shows their exact size: tap a wall to select it, then drag it to move it, drag an end to stretch it, or type a length. **Wall**, **Door**, **Window** and **Counter** draw. Select a door or window to type its width, or drag its ends. A door's **Type** is single, double, sliding or folding (drawn without a swing), or an opening with no door. When a wall moves, its doors, windows, outlets and the counters against it move too. Pinch or scroll to zoom with any tool. Two fingers pan, and so does dragging an empty spot with **Select**. Undo works until you close the room.
- **Add outlets** and **Move outlets** leave the walls alone. Each press of **Outlet**, **Switch**, **Light** or **Other** adds one near the middle of the room, already selected, so you can drag it into place. Outlets the room already has are listed under **Not on the plan yet** and go on the plan the same way.
- An outlet can also be on the outside of a wall, such as on a porch. Drag it through the wall, or select it and choose **Put outside**.
- **Other** is for anything wired in directly. Tap it and choose **Edit device** to pick an icon, such as an EV charger, a water heater or a dishwasher. Until you name it, it goes by that.
- Names are optional. An outlet without one goes by its room, type and number, such as “Kitchen outlet 3”, and you can search for that.
- On a finished plan, tap an outlet to highlight the others on its breaker.
- Under **Table**, **Add outlets** takes several names at once, one per line. **Set rooms** organizes older records under **No room yet**.
- Select a breaker and choose **Assign outlets**. With more than one room drawn, it opens on the map: the whole house, or a card for each room if they are not put together yet. Tap an outlet to link or unlink it, and tap a room to get closer. **List** has every outlet, including those that are not on the map. There you can tap individual outlets or select all visible matches in a room. Search and filters keep your selections. You can add outlets here too. For a vacant breaker, enter a new circuit name or assign an existing circuit on the map first.
- **Apply** saves the selection together. If outlets are moving from other circuits, **Review** shows their current assignments first. Deselecting an existing link keeps the outlet in the directory. Cancel discards the entire selection, including new entries. Undo remains available until another change or panel switch.
- **Find in home** (Ctrl+K or Command+K) jumps from a room, circuit or outlet to its breaker. The review count opens a list of missing information, wire warnings and mappings that need rechecking. Every word has to match, in any order, so “kitchen outlet” finds all the outlets in the kitchen. Use **Table** on the Rooms page, or **Edit circuits as a table** under the breaker map, for detailed editing and search across panels.
- Outlets belong to a room by its name, and plans belong to the home. The assignment picker shows the current panel because outlet numbers and circuits belong to one panel. Run the updated server and interface together so plans, room names and spare breaker ratings persist.

### Whole house

- **Whole house**, at the top of the Rooms page, puts drawn rooms together by floor. Choose **Arrange**, then tap a room to add it.
- With **Match walls**, tap a wall or corner in one room, then the same one in another. An unattached room turns if needed, moves into place, and both rooms scale so the wall lines up. Every later match re-fits all the connected rooms on that floor.
- Walls of similar length match as a **Whole wall**. Walls of very different length only share a line, so the room can still slide along it until you match a corner. You can switch a match between the two.
- You can change a room at any time. Rooms joined to it stay joined and re-fit around the change. Deleting a shared wall removes that match.
- Room plans keep the sizes you entered. If a room has to stretch more than 8% to fit, or a match can’t meet, the room says so and you can check its measurements.
- A shed or another separate building is a room too. Add it to the floor, choose **… is a separate building**, and drag it to where it stands. The distance to the nearest room shows while you do.
- To place it exactly, tap it in **Arrange** and type its **Horizontal** and **Vertical** distance from the house. Tap the arrow beside either one to go the other way. The distances run between the two marked corners, and **Change corners** picks others.
- The view starts close to the house. An arrow at the edge points to a building that is out of view, and tapping it goes there. **Arrange** shows everything.
- Outside Arrange, tap an outlet or breaker to light up everything on that circuit. A dot marks other floors it reaches. Pinch or scroll to zoom, drag to pan, and tap a room to open it.

## Setting up with an AI agent

An AI agent can fill in the panel, outlets and room plans for you, working from a photo of the panel, a video walkthrough and a map view of the house.

1. Open **Files & account → AI access**. Name the token, choose what it may do, and choose **Make token**.
2. Choose **Copy instructions** and paste them into your agent, along with your photos, video and map view. The token is only shown once.
3. Keep Panelbook open if you like. The agent's changes appear within a few seconds.

- A token can always read the home you pick. You choose whether it may edit **breakers and circuits**, **outlets, switches and lights**, and **room plans and floors**. With **Change what is already there** off, it can only add things and fill in blanks. **Delete things** is off unless you turn it on.
- A token never has more access than you do, stops working on the date you choose, and can be revoked at any time. It can't confirm a circuit, share a home or open your account. Changing your password removes your tokens.
- Panelbook keeps a copy of the home from before an agent starts changing it. **Restore** in the same screen goes back to it.
- The agent has to be able to reach your Panelbook address. An agent that runs on a computer in your home can use the same address you do. A cloud agent can't reach a home-only address, and a local-only workspace only answers on its own computer.
- Everything an agent adds is marked unverified. Treat it as a draft, and check a breaker yourself before relying on it.

The API guide is served at `/api/v1` on your Panelbook address and needs no login. In short, `GET /api/v1/homes/{id}` reads a home, `POST /api/v1/homes/{id}/apply` adds or updates everything in one JSON document (add `?dry_run=1` to only check it), and `GET /api/v1/homes/{id}/image?floor=…` returns a picture of the plan so the agent can check its own work. Send the token as `Authorization: Bearer …`.

## Working with panels

Select the home or panel name to manage homes, add a main panel, or link a subpanel to an assigned, rated 240 V feeder. **Panel settings** changes the name and space count. **Print directory** produces a printable directory with breaker ratings. The **Files & account** menu includes **Export JSON**, **Import JSON**, and account settings.

- On **Breaker map**, each row represents one physical space. Two tandem circuits share one row. A double pole has one continuous handle spanning two rows. A quad has one long center handle between two independent half-height handles. Tap a breaker to select it, then tap its amp number or circuit name to edit it. Select the position number to change the breaker type. Leg totals include every recorded rating, including spares.
- Choose **Full panel** (the expand icon on narrower screens) to compare positions without editing. Select any circuit to see its details below the map. **Open breaker** takes you to that position in the editor.
- With a breaker selected, tap its circuit name, type, and press Enter to create it or choose an existing circuit from the suggestions. Use the arrow keys and Enter to select a suggestion, or Escape to cancel. On an occupied breaker choose **Rename** to preserve the circuit and its links. **Unassign** keeps the circuit available for later.
- Hold a grip or breaker handle for a moment (0.4 seconds), then drag. A green outline shows when it is ready to move; quick taps and swipes do not move anything. In **Circuits** mode, moving or swapping assignments leaves the breakers in place. Review any rating changes and wire warnings before confirming. In **Breakers** mode, ratings and circuits move with the hardware. A two-space breaker exchanges both positions with the destination. **Move circuit** or **Move breaker** under **Settings** does the same without dragging. It follows the drag setting, and you can switch between the two before confirming. The undo arrow reverses the last move until the next edit or panel change.
- Under **Settings**, type and amps belong to the breaker. The wire gauge belongs to the circuit, so it goes along when you move or swap the circuit. Tap the circuit under its breaker for **Circuit details**: name, breaker, amps, wire gauge, voltage and printed label, along with connected outlets, protection records, upstream feeders and supplied subpanels. Circuits that are not on a breaker are listed above the map.
- Existing version 4 records migrate assigned ratings to the corresponding breakers. An unassigned circuit's prior rating is retained for comparison when it is assigned. Use the updated client and server together to preserve ratings on vacant breakers.

In the detail view, record **Protection & reset locations** with GFCI, AFCI, or combined protection, the protective device, and its reset location. Outlets / switches use the circuit record by default. Expand **Record protection for this point** to document a separate protective device, or choose **Use circuit record** to remove that override. All separately recorded reset locations also appear near the top of the circuit detail view. These fields are searchable in the circuit and outlet / switch tables.

Breaker and outlet / switch mappings can be **Unverified**, **Confirmed**, or **Needs rechecking**. Confirming records the current date and signed-in username (or “Local workspace” without a login). Changing a circuit's breaker assignment, voltage, or breaker designation flags its confirmed mapping and confirmed connected points for rechecking. Moving a point to another circuit or deleting its circuit also flags its confirmed mapping. The previous confirmation date and person remain visible until it is confirmed again or marked unverified. Detail edits save automatically when a field changes; viewers can read the records. Verification and protection records are included in JSON exports and imports. Older version 4 files start with unverified mappings and unknown protection.

Panel layout and wire warnings are documentation aids. Check the actual panel labeling and applicable electrical rules with a qualified electrician before making installation decisions.

## Development

The server uses Python's standard library, SQLite, and static HTML/CSS/JavaScript. Run `python -m unittest discover -s tests -v` for its integration tests and `node --test tests/test_app.cjs` (Node.js 18 or newer) for frontend validation and mapping regression tests. The Windows build runs in GitHub Actions: PyInstaller builds `PanelbookServer.exe`, Microsoft C builds the launcher with `scripts/panelbook.ico`, and `python scripts/package_release.py` creates separate portable and server ZIPs without `data/`. The Windows CI smoke tests exercise the launcher, automatic close, and updater.
