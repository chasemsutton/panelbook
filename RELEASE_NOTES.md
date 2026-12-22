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
