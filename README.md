# Panelbook

Panelbook is a directory for home electrical panels. Map each breaker to its circuit, draw your rooms and place the outlets, switches and lights, then look up which breaker feeds what. It runs on your own computer or home server, opens in a browser, and works on phones. Everything is stored in one local SQLite database.

- **Windows:** a portable app for one computer. No installation or login needed. See [Windows portable app](#windows-portable-app).
- **Home server:** a Docker image with accounts and sharing. See [Home server](#home-server).

The current stable version is on the [latest release](https://github.com/chasemsutton/panelbook/releases/latest) page, with what changed. Versions marked **Pre-release** on the [releases](https://github.com/chasemsutton/panelbook/releases) page are betas; to run one on a server, see [Update channels](README-HOSTING.md#update-channels).

Panelbook is a record of your wiring, not a safety check. Its wire warnings use cautious reference values. Check the actual panel labeling and applicable electrical rules with a qualified electrician before making installation decisions.

## Windows portable app

1. Download the `Panelbook-Portable` ZIP from the [latest release](https://github.com/chasemsutton/panelbook/releases/latest) and extract it to a folder you can keep.
2. Double-click **`Panelbook.exe`** at the top level. It starts the local server without a console window and opens `http://127.0.0.1:8765/` in your usual browser. Clicking it again while the server is running opens the page again. Pin it to the taskbar for a one-click launcher.
3. Choose **Continue locally without a login** to use Panelbook only from this computer, or create a login for accounts and sharing. The setup code is filled in for you when the launcher opens the page.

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

In a local-only workspace, **Close server when all tabs close** is on by default. A short delay lets page reloads reconnect; if the browser exits without sending a close event, the server stops after its tab heartbeat expires (about three minutes). You can turn the setting off. It is removed when you create a login.

The local administrator's **Check for updates** button downloads a newer stable portable release, checks its SHA-256 digest, replaces app files, and restarts Panelbook. The open browser tab reloads when the new server is ready. It preserves the database in `data/`. If copying or startup fails, the helper restores and restarts the previous app, and writes details to `data/updater.log`. Hosted installations are updated by redeploying the server; administrators are told in **Admin settings** when a new version is out.

`program/Panelbook.cmd` also runs the source version if Python 3.11 or newer is installed and `program/PanelbookServer.exe` is absent. In that mode, start it with `python program/server.py` or the CMD fallback; app updates are done with Git or a new source archive. The portable launcher writes server output to `data/server.stdout.log` and errors to `data/server.stderr.log`.

### Moving from an older version

- **From 0.5.0:** its updater may not find newer versions. Close Panelbook, extract the new ZIP to a new folder, and copy your `data/` folder into it. From 0.5.0.1 on, use **Check for updates**.
- **From 0.4.x:** choose **Export JSON** in the old version, extract the new ZIP to a new folder, and import the file there. Keep the old folder until you have checked the import.
- **From 0.1.4:** choose **Export JSON → Everything** in the browser where your old data appears, then **Import JSON** in the new version. If you can't open the old app, open its original `panelbook.html` at the same path in the same browser to recover its browser storage. Opening the new HTML file with `file://` offers **Export data from this browser** when that data is available. Export before moving or deleting the old files.

Imported homes are added to the workspace; existing homes stay. A panel export can be added or used to replace a panel.

## Saving and earlier versions

- Changes save by themselves. The status at the top (at the bottom of the menu on computers) says **Saved** only once the server has them.
- If the connection drops, or you are signed out while editing, your changes stay in the browser and are sent when it is back. They survive reloading or closing the tab on the same device.
- Changes made in another browser appear within a few seconds. If two people edit at once, both sets of changes are kept; where they changed the same detail, the last one saved wins.
- **Undo** appears after you delete something, and stays available from the undo arrow until your next change.
- **Files & account → Earlier versions** has copies of the home: one for each day you changed it (the last 14), and one from before a panel was deleted or an AI agent started. **Restore** goes back to a copy and keeps the current version there too.
- After the server is updated, open tabs reload themselves once your changes are saved.

## What's new and the tour

The first time you open version 1.0.0 or later with an account from before it, a few pages show where everything went and what is new. The last one offers a tour of the room and house maps on a sample house. Nothing you do on the tour is saved, and your own home stays as it is. **Files & account → What's new** opens the pages again.

## Report an issue

Something doesn't work, or you have an idea? **Files & account → Report an issue** opens [a form on GitHub](https://github.com/chasemsutton/panelbook/issues/new?template=issue.yml) in a new tab. You need a free GitHub account. The version, your browser and whether Panelbook runs on a server are filled in, and you see them before you send anything. Nothing from your homes is included. Everyone can read reports, so leave out passwords, codes and addresses.

## Accounts and sharing

The first login is the super admin. In **Admin settings**, they can assign or remove ordinary admins. Admins can create and delete standard users, reset their passwords, and make setup codes: a one-time code works for one account, and an unlimited-use code works until it is revoked.

Creating an account needs a setup code by default. During setup, or later in **Admin settings**, the super admin can let anyone who can open the page create one. Existing servers keep the setting they had when they are updated.

A server in a container can update itself: **Admin settings** shows when a new version is out, and installs it by itself once nobody is using Panelbook, or right away with **Update now**. The super admin chooses there between stable and beta versions, and can switch the automatic part off. See [Update channels](README-HOSTING.md#update-channels).

A sign-in lasts until 30 days after you last used Panelbook. Users can change their own password with **Password**. If the administrator forgets theirs, open a Command Prompt in the `program` folder and run `PanelbookServer.exe --reset-password USERNAME`, then enter a new password. For the hosted server, see [Reset a forgotten password](README-HOSTING.md#reset-a-forgotten-password).

Use **Share home** to give someone access. Type their exact username, then choose **Editor** (can change everything in the home) or **Viewer** (can look, print and export). Only the owner controls sharing. A home's owner can delete it with **Delete home**, and someone it is shared with can choose **Leave home**. Each account also starts with its own home.

Local-only workspaces can use these features after choosing **Create login**.

## Home server

For Arcane, paste `compose.yaml` into a project; it pulls the hosted image without a Dockerfile. The older `compose.pull.yaml` works the same way. For a source build, use `compose.build.yaml` with the `Panelbook-Server` ZIP from the [latest release](https://github.com/chasemsutton/panelbook/releases/latest). Follow [README-HOSTING.md](README-HOSTING.md) for Proxmox, Docker Compose, LAN HTTP or HTTPS proxy access, firewall access, backups, and updates. The database lives in the Docker named volume `panelbook-data` on the VM.

The app has account passwords, session cookies, roles, and CSRF protection. HTTPS mode adds the `Secure` cookie attribute. For access from outside your home network, use HTTPS and restrict direct access to the backend port to your reverse proxy.

## Mapping rooms and outlets

- The **Outlets** tab shows your outlets, switches and lights as a **Table**, or under **Rooms** with a card for each room. Drawing rooms is optional, and the table opens first until you have drawn one. **Add room** starts a plan from a rectangle, an L-shape or your own walls. A rough size is fine.
- In a room, **Edit room** changes the walls, doors, windows and counters. **Select** moves things and shows their exact size: tap a wall to select it, then drag it to move it, drag an end to stretch it, or type a length. **Wall**, **Door**, **Window** and **Counter** draw. Select a door or window to type its width, or drag its ends. A door's **Type** is single, double, sliding or folding (drawn without a swing), or an opening with no door. When a wall moves, its doors, windows, outlets and the counters against it move too. Pinch or scroll to zoom with any tool. Two fingers pan, and so does dragging an empty spot with **Select**. Undo works until you close the room.
- **Add outlets** and **Move outlets** leave the walls alone. Each press of **Outlet**, **Switch**, **Light** or **Other** adds one near the middle of the room, already selected, so you can drag it into place. Outlets the room already has are listed under **Not on the plan yet** and go on the plan the same way.
- **Existing** lists everything you already have, with a search: outlets, switches, lights and devices from any room. Choosing an outlet that isn't on a map yet moves it to this room. What is already on a map says so, and you can add it again: you get another one with the same name and breaker, which you can change on its own. The same button is under **See this wall**.
- An outlet can also be on the outside of a wall, such as on a porch. Drag it through the wall, or select it and choose **Put outside**.
- Several switches or outlets in one gang box: drag one onto another at the same height and let go when it says **Let go to share a box**. They are listed from left to right as you face the wall, up to six in a box, and move together. **Take out of box** separates one again.
- One above another: drag an outlet to the place of a switch, for example. They have different heights, so they show as one shape with the upper one on top and a pointer to their place on the wall.
- **See this wall** shows a wall from the front with its doors, windows, counters and everything on it. Tap a wall, or something on it, to get there. Drag things sideways or up and down, or type a height, measured from the floor to the middle. Until you do, Panelbook uses the usual heights, marked with **~**: 16 inches for outlets, 44 above a counter and 48 for switches. The buttons at the top turn to the next wall or show the other side of this one.
- **Outlets** and **Room** switch between the two kinds of editing, in the room and on a wall. On a wall, **Room** changes heights only: the top and bottom of a window, the top of a door or counter, the wall itself, and the ceiling. They are optional too.
- Half walls and banisters: under **See this wall** and **Room**, drag the top of the wall down, enter its height, or choose **Banister** or **Half wall**. The ceiling stays where it is. On the maps, a half wall is hollow. Walls drawn in a straight line show as one wall, and each part has its own height. **Split wall** cuts a wall in two where the height changes, and **Join** makes it one again.
- Where outlets would cover each other on a small map, they become dots. Zoom in to see their breakers.
- **Light** is the light itself, not its switch. To record what a switch controls, tap the switch, then **Choose what it controls**, then the lights, outlets or devices. **Whole house** shows the other rooms while you choose. Afterward, **Show what it controls** on the switch and **Show switch** on a light highlight what belongs together. This is optional.
- Linking also fills in a breaker that is missing on one side, and says so.
- When the two halves of an outlet differ, such as one half on a switch or on another breaker, choose which half when you link it, or open **Edit device** and choose **Change** beside **Top and bottom**. The map then shows a number for each half.
- The buttons under a finished plan show or hide outlets, switches, lights and other devices. **Lines** draws a line from each switch to what it controls. They stay as you set them until you close the tab.
- **All breakers**, on top of a plan, shows only what is on one breaker.
- **Other** is for anything wired in directly. Tap it and choose **Edit device** to pick an icon, such as an EV charger, a water heater or a dishwasher. Until you name it, it goes by that.
- Names are optional. An outlet without one goes by its room, type and number, such as “Kitchen outlet 3”, and you can search for that.
- On a finished plan, tap an outlet to highlight the others on its breaker, or tap a wall to list what is on it.
- Under **Table**, **Add outlets** takes several names at once, one per line. **Set rooms** organizes older records under **No room yet**.
- Tap a breaker and choose **Show on map** to see everything on it, on the plan of the whole house. **Table** lists the same things in the outlet table. While none of them are on the plan of the house, the button is **Show in table**.
- Tap a breaker and choose **Add outlets**, or **Add or remove outlets** under **More**. With more than one room drawn, it opens on the map: the whole house, or a card for each room if they are not put together yet. Tap an outlet to link or unlink it, and tap a room to get closer. **+ Add outlets** opens the same map in edit mode, to put new ones on it. **Done** brings you back, with the new ones selected. **List** has every outlet, including those that are not on the map. There you can tap individual outlets or select all visible matches in a room. Search and filters keep your selections. You can add outlets here too. For an empty breaker, choose **Choose what it powers** under **More** and enter a name for the new circuit.
- **Apply** saves the selection together. If outlets are moving from other circuits, **Review** shows their current assignments first. Deselecting an existing link keeps the outlet in the directory. Cancel discards the entire selection, including new entries. Undo remains available until another change or panel switch.
- **Find in home** (Ctrl+K or Command+K) jumps from a room, circuit or outlet to its breaker. Results are listed by kind: a circuit shows its breaker’s number, and an outlet, switch or light shows its symbol. The review count opens a list of missing information, wire warnings and mappings to confirm again. Every word has to match, in any order, so “kitchen outlet” finds all the outlets in the kitchen. Use **Table** under **Breakers** or **Outlets** for detailed editing and search across panels.
- Outlets belong to a room by its name, and plans belong to the home. The assignment picker shows the current panel because outlet numbers and circuits belong to one panel.

### Whole house

- **Whole house**, at the top of the room cards under **Outlets**, puts drawn rooms together by floor. Choose **Put rooms together**, or later **Edit** and **Arrange**, then tap a room to add it.
- **Edit** has two more ways to change the house. With **Outlets**, choose what to add and tap its place, or tap an outlet or a room to go in. With **Rooms**, tap a room to change its walls, doors, windows and counters. The room opens in edit mode, and **Whole house** in the corner takes you back to pick the next one. **Done** ends editing.
- **Whole house** is in the corner of every room, whether you are editing or not. An outlet you selected stays selected, so you can see the rest of its circuit in the other rooms.
- With **Match walls**, tap a wall or corner in one room, then the same one in another. An unattached room turns if needed, moves into place, and both rooms scale so the wall lines up. Every later match re-fits all the connected rooms on that floor.
- Matched walls are green. A dashed line means two walls touch but aren’t matched yet: tap the wall and choose **Match**, or **Match them all**. The rooms stay where they are, and only a small gap between them closes.
- Walls of similar length match as a **Whole wall**. Walls of very different length only share a line, so the room can still slide along it until you match a corner. You can switch a match between the two.
- With **Move rooms**, tap a room to select it, then drag it. Without a selected room, a finger only moves the map. If a room slides out of line with one it is matched to, Panelbook says so, and **Undo** puts it back.
- You can change a room at any time. Rooms joined to it stay joined and re-fit around the change. If they have to change size to keep every match, they do, and it says which ones changed. One **Undo** takes all of it back.
- A wall that matched rooms share is one wall. Doors, windows, openings, half walls and splits you change on one side change on the other side too, also where a long wall runs past several rooms.
- If a change can’t work with a match, Panelbook asks before anything happens: cancel, stretch the rooms to fit, or remove that match. It also asks before you delete a wall that another room shares.
- If two sides were already different, **See this wall** says so. **Make … match this side** copies the side you are looking at to the other room. **Match walls** lists these walls too. Each room has its own color on the map and a small picture of its side, so you can see which one is right before you choose it. If a room only slid along the wall, there is also a button to slide it back.
- Room plans keep the sizes you entered. If a room has to stretch more than 8% to fit, or a match can’t meet, the room says so and you can check its measurements.
- A shed or another separate building is a room too. Add it to the floor, choose **… is a separate building**, and drag it to where it stands. The distance to the nearest room shows while you do.
- To place it exactly, tap it under **Edit** and **Arrange** and type its **Horizontal** and **Vertical** distance from the house. Tap the arrow beside either one to go the other way. The distances run between the two marked corners, and **Change corners** picks others.
- The view starts close to the house. An arrow at the edge points to a building that is out of view, and tapping it goes there. **Arrange** shows everything.
- When you are not editing, tap an outlet to light up everything on its circuit, or choose a breaker to see only what is on it. That stays on when you open a room from there. A dot marks other floors it reaches. Pinch or scroll to zoom, drag to pan, and tap a room to open it.

## Setting up with an AI agent

An AI agent can fill in the panel, outlets and room plans for you, working from a photo of the panel, a video walkthrough and a map view of the house.

1. Open **Files & account → AI access**, or **AI setup** next to what there is to review. Name the token, choose what it may do, and choose **Make token**.
2. Choose **Copy instructions** and paste them into your agent, along with your photos, video and map view. The token is only shown once.
3. Keep Panelbook open if you like. The agent's changes appear within a few seconds.

- A token can always read the home you pick. You choose whether it may edit **breakers and circuits**, **outlets, switches and lights**, and **room plans and floors**. With **Change what is already there** off, it can only add things and fill in blanks. **Delete things** is off unless you turn it on.
- A token never has more access than you do, stops working on the date you choose, and can be revoked at any time. It can't confirm a circuit as checked, share a home or open your account. Changing your password removes your tokens.
- Panelbook keeps a copy of the home from before an agent starts changing it. To go back to it, choose **Restore** under **Files & account → Earlier versions**.
- The agent has to be able to reach your Panelbook address. An agent that runs on a computer in your home can use the same address you do. A cloud agent can't reach a home-only address, and a local-only workspace only answers on its own computer.
- Everything an agent adds is marked **Not confirmed**. Treat it as a draft, and confirm a breaker yourself before relying on it.

The API guide is served at `/api/v1` on your Panelbook address and needs no login. In short, `GET /api/v1/homes/{id}` reads a home, `POST /api/v1/homes/{id}/apply` adds or updates everything in one JSON document (add `?dry_run=1` to only check it), and `GET /api/v1/homes/{id}/image?floor=…` returns a picture of the plan so the agent can check its own work. Send the token as `Authorization: Bearer …`.

## Working with panels

Select the home or panel name to manage homes, add a main panel, or link a subpanel to an assigned, rated 240 V feeder. **Panel settings** changes the name and the number of spaces, from 2 to 84. **Print directory** produces a printable directory with breaker ratings. The **Files & account** menu (**⋯** at the top on a phone) includes **Export JSON**, **Import JSON**, and account settings.

- On **Breakers**, each row represents one physical space. Two tandem circuits share one row. A double pole has one continuous handle spanning two rows. A quad has one long center handle between two independent half-height handles. Leg totals include every recorded rating, including spares.
- Tap a breaker to see its card: **Show on map** shows where its outlets are, **Confirm** checks it for real, **Move** puts it somewhere else, and **More** opens everything you can change. Tap the breaker again to edit its name or amps right there. Circuits that are not on a breaker are listed above the panel.
- **More** has the name, everything on the breaker, its type and amps, the wire, the color and icon, voltage, and what the printed directory shows. Type and amps belong to the breaker. The wire belongs to the circuit, so it goes along when you move or swap the circuit.
- When you type a name, press Enter to create the circuit or choose an existing one from the suggestions. Use the arrow keys and Enter to select a suggestion, or Escape to cancel. On an occupied breaker choose **Rename** to preserve the circuit and its links. **Take this circuit off the breaker**, under **More**, keeps the circuit available for later.
- Circuits get an icon from their name, such as a lamp for “Kitchen lights”. They have no color until you pick one under **More**. **Color circuits automatically** in **Panel settings** colors every circuit you haven't given a color yourself. **No color** on a circuit keeps that one plain.
- To move a circuit, hold its name for a moment, then drag. To move the whole breaker with its rating, hold the breaker itself. On a computer you can also drag the three lines beside a name without waiting. While you drag, the panel shows in green how it will look once you let go, including any wire warning; if something can't go there, it says why. Quick taps and swipes do not move anything. Review any rating changes and wire warnings before confirming. A two-space breaker exchanges both positions with the destination. **Move** on the card does the same without dragging. **Undo** reverses the last move until the next edit or panel change.
- If nothing is connected to a breaker, choose **Mark as spare**. If there is no breaker, set its type to **No breaker, blank space**. Neither counts as empty, and typing "Spare" or "Blank" as the name does the same.
- **Table** lists every circuit. Search it, choose which field to search and whether to include the other panels, and tap a heading to sort. On a phone, tap a row to change it, and use the button beside the search for the search and sort options. **Outlets** has the same kind of table.
- **Full panel** shows all positions at once to compare with your real panel. On a phone it is in the **⋯** menu, together with search, printing and the settings. Select any circuit to see its details below the panel. **Open breaker** takes you to that position in the editor.
- Wire is copper unless you choose **Aluminum**. When a breaker is larger than the reference value for its circuit's wire, a warning shows on the map and in the review list. If you have checked the wire against your local code, you can hide the warning for that circuit. It comes back if the breaker size or the wire changes.

To confirm that a breaker is recorded correctly, tap it and choose **Confirm**. Turn it off, then tap everything that lost power. Anything that still has power is on another breaker. **Map** shows the outlets on your rooms instead of in a list. There you can also tap one without a breaker, and it is added to this one. Panelbook keeps the date and your username (or “Local workspace” without a login). If the circuit later moves to another breaker, or an outlet to another circuit, it says **Confirm again**. Viewers see what is confirmed but can't change it.

**GFCI or AFCI reset button** under **More** is for writing down which protection a circuit has and where to press reset: on the breaker, on one of its outlets, or somewhere else. If one outlet differs, choose it under **Is it different for one outlet?** You can search for these in the circuit and outlet tables. Changes save by themselves, and JSON exports and imports include what is confirmed and the reset locations.

Wire warnings use 60 °C reference values for copper and aluminum. They are documentation aids, not a substitute for the panel's labeling, your local code or a qualified electrician.

## Development

The server uses Python's standard library, SQLite, and static HTML/CSS/JavaScript. Run `python -m unittest discover -s tests -v` for its integration tests and `node --test tests/test_app.cjs` (Node.js 18 or newer) for frontend validation and mapping regression tests. The Windows build runs in GitHub Actions: PyInstaller builds `PanelbookServer.exe`, Microsoft C builds the launcher with `scripts/panelbook.ico`, and `python scripts/package_release.py` creates separate portable and server ZIPs without `data/`. The Windows CI smoke tests exercise the launcher, automatic close, and updater.
