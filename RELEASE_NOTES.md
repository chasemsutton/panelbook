# Panelbook 1.0.0

Panelbook has a new design, maps of your rooms and your whole house, setup by your own AI agent, and
a server that updates itself. Everything you had is still there. The first time you open it,
**What's new** shows where things went and offers a tour on a sample house.

**The panel**

- The breakers look like the ones in your panel, with the amps on the handles. Tandems, double poles
  and quads each have their real shape.
- **Layout** and **Circuits** are now together in **Breakers**. **Panel** and **Table** at the top
  switch between the panel and a list you can search and sort.
- Tap a breaker for a card with what you can do: its outlets, **Confirm**, **Move** and **More**. Tap
  again to change its name or amps right there.
- If you type a new name over a circuit, Panelbook asks whether to rename it or create a new one.
- Hold a circuit's name to drag it to another breaker, or hold a breaker to move all of it. Panelbook
  shows how the panel will look, and warns when a breaker is too big for the wire.
- Every circuit gets an icon from its name, and a color if you want. Mark a breaker as **Spare** or a
  space as **Blank**. Panels can have 2 to 84 spaces.

**Rooms and the whole house**

- Draw each room with its walls, doors, windows, counters and half walls. Place outlets, switches,
  lights and devices such as a water heater or an EV charger.
- **See this wall** shows a wall from the front, with the height of everything on it.
- Put rooms together floor by floor. Walls you match stay matched: a door you change on one side
  changes on the other side too. Sheds and other separate buildings work as well.
- Tap an outlet and everything on its breaker lights up. **All breakers** shows only one breaker.
- Link switches to the lights and outlets they control, also in another room.
- All of this is optional. Without any maps, **Outlets** is a table like before.

**Finding and confirming**

- **Find anything** finds rooms, circuits, outlets and breakers in the whole home.
- **Confirm** helps you check a breaker: switch it off, then tap what lost power, in a list or on the
  map. "Unverified" is now called **Not confirmed**. What you recorded before is kept.

**Setting up with AI**

- Under **AI access**, make a token for an AI agent you already use, and choose what it may do. From
  photos of your panel, a floor plan or a video, it can enter the breakers, rooms and outlets.
- Panelbook keeps a copy of the home from before the agent changes anything.

**Saving**

- Changes are kept when the connection drops, and sent when it is back. Edits made in two places at
  the same time are combined.
- Deleting something shows **Undo**, and **Earlier versions** has a copy for each day you changed
  something.

**On a phone**

- The whole app is made for a phone now, with everything in reach at the bottom of the screen. The
  keyboard no longer covers what you type in.

**Accounts and servers**

- A server in a container updates itself. New versions install once nobody has used Panelbook for
  10 minutes, or right away with **Update now** in **Admin settings**. If one doesn't start, the
  version and the database from before come back. The super admin can switch this off, or choose the
  Beta channel to get new things sooner.
- New servers ask for a setup code to create an account. A server that is already running keeps its
  setting. To change it, use **Require a setup code for new accounts** in **Admin settings**.
- Share a home by typing the person's exact username. You stay signed in until 30 days after you last
  used Panelbook.

**Something wrong, or an idea?**

- **Files & account → Report an issue** opens a form on GitHub, with your version and browser filled
  in. Nothing from your homes is in it.

## How to update

- **Home server:** pull the new image and start the container again, once. In Arcane, redeploy the
  project. With Docker Compose, run `docker compose pull panelbook` and then
  `docker compose up -d panelbook`. Your data stays in the `panelbook-data` volume. From then on,
  Panelbook updates itself. To stay on a fixed version, see
  [How a container updates itself](https://github.com/chasemsutton/panelbook/blob/main/README-HOSTING.md#how-a-container-updates-itself).
- **Windows:** choose **Check for updates** in the menu.

Make a backup first if you may want to go back. Older versions can open the database, but they lose
the rooms, maps and other new details when they save. Reload any Panelbook tab that was open during
the update.

Hosted image: `ghcr.io/chasemsutton/panelbook:latest`.

---

# Panelbook 0.6.0-alpha.24

**Rooms and maps**

- When the two sides of a matched wall are different, you can now see which is which before you
  choose. Each room has its own color on the map and a small picture of its side of the wall.
- If a room only slid along the wall, there is a button to slide it back by the right distance.
- In **Arrange**, only a room you selected first moves with your finger. Before, a finger on any
  room moved it, so panning the map could move the house by accident.
- If you do drag a room out of line with one it is matched to, Panelbook says so, and **Undo**
  puts it back.
- Making one side of a wall like the other deleted a door that was only a little further along,
  instead of moving it. This is fixed, also under **See this wall**.

Hosted alpha image: `ghcr.io/chasemsutton/panelbook:alpha`. A server that updates itself gets this
version on the Alpha channel.

---

# Panelbook 0.6.0-alpha.23

**Rooms and maps**

- **Whole house** is now in the corner of every room, whether you are editing or not. An outlet you
  selected stays selected, so you can see the rest of its circuit in the other rooms.
- **Match walls** shows a matched wall in green over its whole length. Before, only the part where
  the match was made was green, so the rest of a split wall looked unmatched.
- Walls that touch but aren't matched have a dashed line. Tap one and choose **Match**, or use
  **Match them all**. The rooms stay where they are, and only a small gap between them closes.
- **Match walls** lists the walls that are different on their two sides. It shows what each room
  has there, so you can choose the one that is right. **Undo** takes it back.
- Tapping a wall that is already matched shows its match, and no longer starts a new one by
  accident.
- **See this wall** also says that the other side is different while a part of the wall is selected.

**Updating**

- An update that was installed within a second or so after Panelbook started could be thrown away.
  Panelbook then went on with the version it had. This is fixed in the container image.

Hosted alpha image: `ghcr.io/chasemsutton/panelbook:alpha`. A server that updates itself gets this
version on the Alpha channel.

---

# Panelbook 0.6.0-beta.21

**Updating**

- A server in a container now updates itself. New versions install once nobody has used Panelbook
  for 10 minutes, or right away with **Update now** in **Admin settings**. It takes a few seconds,
  and open pages come back by themselves.
- **Admin settings** has an **Update channel**: Stable for finished versions, or Beta to get new
  things sooner. Changing it never installs an older version.
- **Install updates automatically** is on. The super admin can switch it off there.
- Before a new version first runs, the database is copied. If the version doesn't start, that copy
  is put back and the version from before runs again.
- To stay on a fixed version, set `PANELBOOK_SELF_UPDATE=off` in the Compose environment. How it
  all works is under [Update channels](https://github.com/chasemsutton/panelbook/blob/beta/README-HOSTING.md#update-channels).
- The `beta` image only changes when there is a beta. It also changed with every small edit before.

**What's new and a tour**

- People who used Panelbook before 1.0.0 get a **What's new** window the first time they open 1.0.0
  or later. It shows where the old tabs went and what the big new things are.
- It ends with a tour of the rooms and the house map, on a sample house. Both are also under
  **Files & account → What's new**.

**Rooms and maps**

- **Assign outlets** has **+ Add outlets** on its map. It opens the room to add them, then brings
  you back with the new ones selected.
- **Edit** on the whole house now has **Outlets**, **Rooms** and **Arrange**. Tap a room to go in
  and change it, and use **Whole house** to go back and pick the next one, all without leaving
  edit mode.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. Redeploy once to get this version. After
that, Panelbook updates itself.

---

# Panelbook 0.6.0-beta.20

**Rooms and maps**

- A wall that two matched rooms share is now one wall. Doors, windows, openings, half walls and
  splits you change on one side change on the other side too, also where a long wall runs past
  several rooms. A message names the room that changed, and one **Undo** takes back both.
- When you resize a room, the rooms matched to it shift or change size to keep every match. If
  that isn't possible, Panelbook asks first: cancel, remove that match or, when it can work,
  stretch the rooms to fit. It also asks before you delete a wall another room shares.
- If the two sides of a wall were already different, the wall view says so. **Make … match this
  side** copies the side you are looking at to the other room.
- An opening goes up to the ceiling, or to the top of a half wall, unless you enter a height. It
  was drawn 80 inches high, like a door, with a strip of wall above it.

**Breakers**

- The button on a breaker's card that shows its outlets now says **Show on map**, or **Show in
  table** when none of them are on the plan of the house.
- The search in **Existing**, **Assign outlets** and **Set rooms** says what it finds: outlets,
  switches and lights.

**AI access**

- The API doesn't link the two sides of a wall by itself. Its guide now tells agents to send
  doors, openings and half walls for both rooms.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. Redeploy to update.

---

# Panelbook 0.6.0-beta.19

**Find anything**

- Results are listed by kind: rooms, circuits, then outlets, switches and lights, and breakers
  without a circuit.
- A circuit shows its breaker's number and amps instead of an icon, so it no longer looks like an
  outlet. The list of things to review does the same.

**Rooms and maps**

- **Existing** lists only outlets, switches, lights and devices you already have. Circuits are no
  longer in it. To add an outlet to a circuit, tap **Outlet**, then **Edit outlet**.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. Redeploy to update.

---

# Panelbook 0.6.0-beta.18

**On an iPhone**

- Searching in **Set rooms** or **Assign outlets**, or typing a room or a new circuit's name
  there, no longer moves the top of the sheet above the screen. The sheet gets shorter to fit
  above the keyboard, and what you aren't using hides until the keyboard is gone.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. Redeploy to update.

---

# Panelbook 0.6.0-beta.17

**Rooms and maps**

- **Existing**, next to **Outlet**, **Switch**, **Light** and **Other**, lists everything you
  already have, with a search. It is also under **See this wall**.
- Your circuits are in it too. Choosing one adds an outlet, light or appliance on its breaker,
  depending on its name.
- An outlet that isn't on a map yet moves to the room you are in. What is already on a map says
  so, and you can add it again. Each one is a copy you can change on its own.
- The notice that **Add outlets** goes to edit mode has **Don't show this again**.

**Confirming a breaker**

- **Map** shows the outlets on your rooms, so you can tap what lost power where it is. Outlets on
  other breakers are faded.
- An outlet without a breaker can be tapped there too, and is added to the breaker you confirm.

**On an iPhone**

- The bar at the top of a breaker's details stays in place when you pull the sheet down past its
  end.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. Redeploy to update.

---

# Panelbook 0.6.0-beta.16

**On an iPhone**

- The bar at the bottom floats over the page, without a fade that was cut off above Safari's
  address. Menus, dialogs and room editors go on to the bottom of the screen.
- **Find anything** keeps its search field at the top, and the list ends above the keyboard.
  Other dialogs that open with a field no longer end up above the screen, and stay above the
  keyboard while you type.
- The page behind a menu, a dialog or the settings no longer scrolls along with your finger.

**Setting up with AI**

- **AI setup** next to what there is to review opens **AI access**. It shows while a panel has
  empty spaces or something to review.
- A card with the rooms offers to have an AI agent draw them and place the outlets, until every
  room has both.
- You can hide these suggestions. Making a token hides them too.
- **AI access** has its own tile in the menu on a phone. **Things to review** is in the list
  below it.

**The panel**

- Heat pumps have their own icon, also for AI agents.
- On a phone, the name of a double breaker is in the middle of the space below its icon.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. Redeploy to update.

---

# Panelbook 0.6.0-beta.15

**A new look**

- The breaker panel, tables, menus and dialogs have a new design. The panel itself looks the
  same, with a tile for each circuit beside its breaker.
- Every circuit gets an icon from its name. Circuits have no color until you pick one under
  **More**, where you can also choose another icon.
- To color them all, turn on **Color circuits automatically** in **Panel settings**. Colors you
  picked yourself stay.
- Tap a breaker to see its card with what you can do: its outlets, **Confirm**, **Move** and
  **More**. The second tap still edits its name or amps.
- **More** has everything about a breaker and its circuit in one place, and saves by itself.
- **Panel** and **Table** at the top switch between the panel and the table of circuits. On a
  phone, tables now show one line for each circuit or outlet, with the same search, filters
  and sorting. Tap a line to change it.
- On a phone, search, printing, **Full panel** and the settings are in the **⋯** menu.

**Confirming**

- **Confirm** tells you what to do: turn the breaker off, then tap everything that lost power.
  Nothing counts until you press the button. What moved since then says **Confirm again**.
- "Unverified" and "Needs rechecking" are now **Not confirmed** and **Confirm again**. What
  you recorded before is kept.
- Where to press reset on a GFCI or AFCI is one line that you can open.

**Moving**

- Hold a circuit's name to move the circuit, or hold the breaker to move the whole breaker. The
  **Drag** setting is gone. On a computer, the three lines still drag without waiting.

**Outlets**

- The **Rooms** tab is called **Outlets** again. Drawing rooms is optional: until you have
  drawn one, it opens on the table.

**Half walls and banisters**

- A wall can be lower than the ceiling. Under **See this wall** and **Room**, drag its top
  down, enter a height, or choose **Banister** or **Half wall**.
- Walls drawn in a straight line now show as one wall. Tap a part to change only that part.
- **Split wall** cuts a wall in two where the height changes. Drag the line to the right place.
  Doors, windows and outlets stay where they are, and the parts can be joined again.
- A wall that two rooms share has one height. Half walls are hollow on the maps.
- AI agents can read and set half walls too.

**Spares and blanks**

- Mark a breaker with nothing connected as a **Spare**, or a space without a breaker as
  **Blank**. They no longer count as empty, and the printed directory says so too.
- The **Next open** button is gone.
- AI agents can read and set colors, icons, spares and blanks too.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. Redeploy to update.

---

# Panelbook 0.6.0-beta.14

**One breaker at a time**

- Select a breaker and choose **See outlets** to see everything on it, on the plan of the
  whole house. **Table** lists the same things in the outlet table. Without a plan of the
  house, the table opens right away.
- On the whole house and in a room, **All breakers** shows only what is on one breaker.

**Switches and what they control**

- Lights are round now, because they are the lights themselves and not their switches.
- Tap a switch, then **Choose what it controls**, then tap lights, outlets or devices.
  **Whole house** shows the other rooms while you choose. Afterward, tap a switch or a
  light to show what belongs together. This is optional.
- A breaker that is missing on one side is filled in when you link the two.
- The top and bottom half of an outlet can differ, in their switch, their breaker or both.

**Maps**

- Buttons under the map show or hide outlets, switches, lights and other devices. **Lines**
  draws lines from switches to what they control. It starts off.
- **Outlets** and **Room** switch between editing the outlets and editing the room.
- On a wall, **Room** changes heights only: windows, doors, counters and the ceiling. Until
  you enter one, the usual height is used.
- Gang boxes are narrower when you see a wall from the front.

**AI agents**

- Agents can read and set what a switch controls, the two halves of an outlet, and the
  heights of windows, doors, counters and ceilings.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. Redeploy to update.

---

# Panelbook 0.6.0-beta.13

**Gang boxes and walls**

- Switches and outlets can share a gang box, up to six, in their real order. Drag one
  onto another and let go when it says **Let go to share a box**.
- An outlet can be right below or above a switch. They show as one shape with the upper
  one on top.
- **See this wall** shows a wall from the front, with its doors, windows and counters. Tap
  a wall in a room to get there. You can move things, enter their real height, turn to the
  next wall, or see the other side. Heights are optional: until you enter one, the usual
  one is used.
- On small maps, outlets that would cover each other become dots.
- AI agents can read and set heights and places in a gang box.

**Moving breakers**

- Drag by the three lines beside a breaker. While you drag, the panel shows how it will
  look once you let go, with any wire warning. Text no longer gets selected on the way.

**Updates**

- Admins of a server see when a new version is out, in **Admin settings**. Set
  `PANELBOOK_UPDATE_CHECK=off` to turn that off.

**Fixed**

- If a page was reloaded right after a change was saved, later changes could show as
  **Saved** without being saved. They were gone after the next reload.
- A name you are typing no longer disappears when someone else’s changes arrive.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. Redeploy to update.

---

# Panelbook 0.6.0-beta.12

**Saving**

- If the connection drops while you are editing, your changes are kept and sent when it
  is back, even if you reload or close the tab. **Saved** only shows once the server has
  them.
- You stay signed in until 30 days after you last used Panelbook. If you do have to sign
  in again while editing, a window asks for your password and nothing is lost.
- Open tabs reload themselves after the server is updated, once your changes are saved.

**Undo and earlier versions**

- Deleting a circuit, outlet, room plan or panel shows **Undo**.
- **Earlier versions**, in the menu, has a copy of the home for each day you changed it,
  and one from before each deleted panel.

**Panels and wire**

- Panels from 2 to 84 spaces.
- Aluminum wire and more wire sizes. Copper is assumed unless you choose otherwise.
- If you have checked a wire warning against your local code, you can hide it for that
  circuit. It comes back if the breaker size or wire changes.

**Accounts**

- New servers need a setup code to create an account, unless you choose otherwise during
  setup. **Servers that are already running keep their setting.** To change it, turn on
  **Require a setup code for new accounts** in **Admin settings**.
- Share a home by typing the person's exact username. Only admins can see the list of
  users.
- Limits on sign-ups, password guesses and storage for each account.
- People with view-only access see who shared the home with them, without controls they
  can't use.

**Also**

- **Find in home** finds rooms.
- The map under **Assign outlets** is bigger on a phone held sideways.
- Windows close with **Done** or **Cancel**, text is easier to read, and the wording is
  simpler. Typing in long tables is faster.

Reload any Panelbook tab that was open before this update. From this version on, tabs do
that themselves.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. Redeploy to update.

---

# Panelbook 0.6.0-beta.10

- Outlets can be on the outside of an outer wall. Drag one through the wall, or select
  it and choose **Put outside**.
- **Other** devices can have an icon: EV charger, water heater, dishwasher, disposal,
  range, smoke alarm and more. Add one, then choose the icon under **Edit device**.
  Without a name, it goes by its icon.
- **Assign outlets** opens on a map of the house, or on a card for each room if they are
  not put together yet. **List** is still there. On phones the keyboard no longer opens
  by itself.
- Sheds and other separate buildings: the house view starts close to the house, with an
  arrow at the edge that points to a building out of view.
- In **Arrange**, tap a separate building to type its horizontal and vertical distance
  from the house, and choose the corners to measure between.
- Less empty space below the buttons for adding outlets, so the plan is bigger.
- Names on a plan no longer cover other outlets.
- AI access can put outlets on the outside of walls and set icons.

Reload open Panelbook tabs after updating. A tab that is still on an older version
drops icons and moves outside outlets back inside when it saves.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. Redeploy to update.

---

# Panelbook 0.6.0-beta.9

- Adding outlets is simpler. Each press of **Outlet**, **Switch**, **Light** or
  **Other** adds one near the middle of the room, clear of the others and already
  selected. Drag it into place. Tapping or dragging on the plan never adds anything.
- Outlets that are not on the plan yet go on the same way, from a list below the
  buttons.
- Cleaner room drawings: walls join properly at corners, doors and windows line up with
  their walls, and counters that touch are drawn as one.
- Clearer outlet, switch and light symbols. They are outlined until their breaker is
  known, then filled in with its number.
- On phones, a room stays the same size when you start or finish editing it.
- One consistent look for buttons, menus and text fields, with short animations. They
  are off if your device is set to reduce motion.

Reload open Panelbook tabs after updating.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. Redeploy to update.

---

# Panelbook 0.6.0-beta.8

- Outlets and walls are now edited separately. **Edit room** changes walls, doors,
  windows and counters. **Add outlets** and **Move outlets** only touch outlets,
  switches and lights.
- **Add outlets** says that it takes you to edit mode, then opens the outlet tools.
- Tap something to select it before you can drag it. Dragging anything else moves the
  view.
- Outlets hold on to a wall by their edge, so they stay against it at every zoom. On a
  wall inside a room they keep the side you put them on.
- New outlet, switch, light and other symbols, with the breaker number underneath.
- Editing an outlet on a phone or tablet no longer opens the keyboard by itself.
- Room names in the whole-house view stay clear of walls, doors and counters, and run
  along narrow rooms.
- AI access: devices on a wall inside a room have a `faces` side.

Reload open Panelbook tabs after updating. An older tab would drop the side an outlet
faces.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. Redeploy to update.

---

# Panelbook 0.6.0-beta.7

- Add **windows** to room plans.
- Doors can be any width: type it in inches or drag an end. Choose single, double,
  sliding or folding (drawn without a swing), or an opening with no door.
- Wire gauge is now shown as a setting of the circuit, separate from the breaker's
  type and amps. It moves with the circuit.
- The move button says **Move circuit** or **Move breaker**, and its dialog explains
  what moves and what stays.
- **Show all** is now **Reset view**.
- Wide doors no longer catch taps meant for things around them, and messages in the
  room editor are readable again.
- AI access: rooms have a `windows` list, and doors have a `type`.

Reload open Panelbook tabs after updating. An older tab would save windows as doors.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. Redeploy to update.

---

# Panelbook 0.6.0-beta.6

- Pinch or scroll to zoom in a room, and pan with two fingers, while viewing or
  editing. It works with every tool, and a pinch takes back anything the first
  finger had started. **Show all** returns to the whole room.
- Simpler controls for the selected breaker: number, circuit and key facts in one
  header, then settings as plain rows. Opening them no longer hides the breaker.
- The breakers sit in a panel frame with a clear top and bottom.
- Add a page icon for browser tabs and the Home Screen, and straighten the logo.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. Redeploy to update.

---

# Panelbook 0.6.0-beta.5

**AI access**

- Make an API token under **Files & account > AI access** and choose what it may do:
  breakers and circuits, outlets / switches / lights, room plans, changing what is
  already there, and deleting. Tokens can expire and can be revoked at any time.
- **Copy instructions** gives an AI agent what it needs to set up a home from a panel
  photo, a walkthrough video and a map view. The API guide is at `/api/v1`.
- Panelbook keeps a copy of the home from before an agent starts changing it. Restore
  it from the same screen. Everything an agent adds is marked unverified.

**Rooms and whole house**

- Draw a plan of each room with walls, doors, open doorways and counters, and place
  outlets, switches and lights on it. Names are optional.
- Put rooms together by floor. Match walls or corners and the rooms scale to fit each
  other, including after later changes.
- Tap an outlet or breaker on the plan to light up everything on that circuit.

**Breaker map**

- The Circuits page is now part of the breaker map. Tap a circuit under its breaker
  for its details. The table is still available below the map.

**Saving**

- Changes made elsewhere appear within a few seconds. Edits made at the same time in
  two places are combined instead of stopping with a save conflict.

Reload open Panelbook tabs after updating.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. Redeploy to update.

---

# Panelbook 0.6.0-beta.4

- The first tap on a breaker only selects it. With it selected, tap the amp number
  or circuit name to edit; the text is selected for replacement.
- Tapping another breaker while editing saves the edit and closes the keyboard.
- Disable pinch and double-tap page zoom on touch screens. Scrolling is unchanged.

---

# Panelbook 0.6.0-beta.3

- Restore touch scrolling when swiping over breaker handles, grips, and numbers.
- Select a breaker for dragging only after the 0.4-second hold completes.
  Quick swipes scroll normally; held drags still move breakers.
- Two-finger gestures cancel a pending drag and keep native zoom available.

---

# Panelbook 0.6.0-beta.2

- Hold a breaker handle or grip for 0.4 seconds before dragging. A green outline
  shows when it is ready; quick taps, swipes, and canceled holds leave it in place.
- Mobile circuit-name inputs prevent iPhone focus zoom while preserving pinch zoom.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. Redeploy to update.

---

# Panelbook 0.6.0-beta.1

This prerelease redesigns Panelbook around the breaker map, with matching
desktop and mobile layouts.

- Edit breaker ratings and circuit names on the map. Move circuits or complete
  breakers with drag and drop or the move menu, review mismatches, and undo.
- Standard spaces stay aligned. Tandems share one space; double poles and
  quad center pairs have continuous handles with upright amp markings.
- Compare your physical panel using Full panel view, and jump to a breaker
  from the home search or the review queue.
- Assign outlets in a room-grouped picker, create several outlets at once,
  and organize rooms in bulk. Circuit and outlet directories have card and
  table views.
- Existing version 4 data is supported. Rooms and vacant breaker ratings
  persist independently.

Hosted beta image: `ghcr.io/chasemsutton/panelbook:beta`. GitHub beta builds
do not change `latest`. Redeploy to update; the database remains in the
existing volume. Back up before switching, and see README-HOSTING.md for
rollback considerations.

---

# Panelbook 0.5.0.11

Circuits and outlets / switches are compact on phones.

- Each circuit appears as a short card with its name and chips for breaker, voltage, amps, wire size, and verification. Undersized wire stays highlighted.
- Each outlet / switch shows its name, number, circuit, verification, and a one-line location. Tap the card to read a long location in full, and tap again to shorten it.
- Tap the pencil to open a card's fields for editing, then **Done** to close it. One card per list is open at a time, and new circuits and outlets / switches open ready to edit.
- Desktop tables and printed directories are unchanged.

Existing accounts and data remain in the `panelbook-data` volume. In Arcane, redeploy the project to pull the updated image.

The Windows and hosted packages are `Panelbook-Portable-v0.5.0.11.zip` and `Panelbook-Server-v0.5.0.11.zip`. Windows portable users can install this release with **Check for updates**.
