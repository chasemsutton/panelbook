import copy
import hashlib
import json
import re
import struct
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import zlib
from pathlib import Path

from program import agent_api
from program.agent_api import AgentError, Book, Update, length
from program.server import PanelbookServer, database, initial_panel, initialize_database, validate_home

ALL = agent_api.PERMISSIONS
ADD_ONLY = ("panels", "devices", "rooms")
EXAMPLE = json.loads(re.search(r"```json\n(.*?)```", agent_api.GUIDE, re.S)[1])


def empty_home():
    return Book(validate_home({"name": "Home", "panels": [initial_panel(77)]})).home


def apply(home, document, can=ALL):
    """Apply a document the way the server does, and check the result is a valid home."""
    before = copy.deepcopy(home)
    update = Update(home, can)
    result = validate_home(update.run(copy.deepcopy(document)))
    assert home == before, "the stored home must not be touched"
    return result, update.result()


def refusal(home, document, can=ALL):
    try:
        Update(home, can).run(copy.deepcopy(document))
    except AgentError as error:
        return error
    raise AssertionError("This should have been refused.")


class DocumentTests(unittest.TestCase):
    def test_guide_example_works_and_is_safe_to_repeat(self):
        home, result = apply(empty_home(), EXAMPLE)
        self.assertEqual(result["warnings"], [])
        self.assertEqual(result["review"]["problems"], [])
        self.assertEqual([p["name"] for p in home["panels"]], ["Main panel", "Garage panel"])
        again, repeat = apply(home, EXAMPLE)
        self.assertEqual(again, home)
        self.assertEqual({key for counts in repeat["summary"].values() for key in counts}, {"unchanged"})
        # What GET returns can be sent straight back, even by a token that may only add.
        described = json.loads(json.dumps(Book(home).describe()))
        self.assertEqual(apply(home, described, ADD_ONLY)[0], home)
        self.assertEqual(apply(home, described, ())[0], home)

    def test_devices_can_share_a_gang_box_and_have_a_height(self):
        room = {"rooms": [{"name": "Hall", "width": 120, "depth": 96}]}
        at = {"room": "Hall", "wall": "south", "at": 60}
        home, result = apply(empty_home(), {**room, "devices": [{**at, "kind": "switch", "name": "Porch", "gang": 2}, {**at, "kind": "switch", "name": "Hall light", "gang": 1, "height": 46},
                                                                {**at, "kind": "outlet", "height": "1' 4\""}, {"room": "Hall", "kind": "switch", "wall": "north", "at": 20, "gang": 1}]})
        points = {p["name"]: p for p in home["panels"][0]["points"]}
        self.assertEqual(points["Porch"]["box"]["id"], points["Hall light"]["box"]["id"])
        self.assertEqual([points[name]["box"]["place"] for name in ("Hall light", "Porch")], [0, 1])
        self.assertEqual([points[name]["height"] for name in ("Hall light", "Porch")], [46, 46], "a box has one height")
        outlet = next(p for p in home["panels"][0]["points"] if p["kind"] == "outlet")
        self.assertEqual((outlet["height"], outlet.get("box")), (16, None))
        self.assertEqual(len(result["warnings"]), 1)
        self.assertIn("Nothing else is in this gang box", result["warnings"][0]["message"])
        shown = {d["name"]: d for d in Book(home).describe()["devices"]}
        self.assertEqual([(shown[name]["gang"], shown[name]["height"]) for name in ("Hall light", "Porch")], [(1, 46), (2, 46)])
        self.assertNotIn("gang", shown[None])
        # Everything can be sent back as it is, and two devices can trade places.
        self.assertEqual(apply(home, json.loads(json.dumps(Book(home).describe())), ())[0], home)
        again, _ = apply(home, {"devices": [{**at, "kind": "switch", "gang": 1, "name": "Porch"}, {**at, "kind": "switch", "gang": 2, "name": "Hall light"}]})
        self.assertEqual([d["name"] for d in sorted((d for d in Book(again).describe()["devices"] if d.get("gang")), key=lambda d: d["gang"])], ["Porch", "Hall light"])
        # Without names, their place in the box tells them apart.
        plain = {"devices": [{**at, "kind": "switch", "gang": n, "breaker": None} for n in (1, 2, 3)]}
        three, _ = apply(apply(empty_home(), room)[0], plain)
        self.assertEqual(len(three["panels"][0]["points"]), 3)
        self.assertEqual(apply(three, plain)[0], three)
        error = refusal(home, {"devices": [{**at, "name": "Porch", "gang": 1}]})
        self.assertIn("both number 1", error.problems[0]["message"])
        self.assertEqual(error.problems[0]["at"], "devices[0].gang")
        self.assertIn("another height", refusal(home, {"devices": [{**at, "name": "Closet", "kind": "switch", "gang": 3, "height": 50}]}, ADD_ONLY).problems[0]["message"])
        self.assertIn("light itself", refusal(home, {"devices": [{**at, "name": "Lamp", "kind": "light", "gang": 3}]}).problems[0]["message"])
        self.assertIn("1 to 240", refusal(home, {"devices": [{**at, "name": "Porch", "height": 300}]}).problems[0]["message"])
        # Moving one takes it out, and the one that stays is no longer in a box.
        moved, result = apply(home, {"devices": [{"room": "Hall", "name": "Porch", "wall": "east", "at": 40}]})
        self.assertFalse([p for p in moved["panels"][0]["points"] if p.get("box") and p["name"]])
        self.assertIn("taken out of the box", result["warnings"][0]["message"])

    def test_lengths_accept_common_ways_of_writing_them(self):
        for value, inches in ((150, 150), (12.4, 12), ("150", 150), ("12'", 144), ("12' 6\"", 150), ("12′ 6″", 150), ("12'6", 150), ("12 ft 6 in", 150),
                              ("12.5 feet", 150), ("6 1/2\"", 7), ("3.81 m", 150), ("381cm", 150), ("-2'", -24)):
            self.assertEqual(length(value, "x"), inches, value)
        for value in (None, True, "", "wide", "12 parsecs", [], {}, float("nan"), "5 1/0"):
            with self.assertRaises(agent_api.Problem):
                length(value, "x")

    def test_every_mistake_is_listed_with_its_place(self):
        error = refusal(empty_home(), {
            "panels": [{"name": "Main panel", "breakers": [{"position": "5/8"}, {"position": "30"}, {"position": "1", "ampss": 20}, {"position": "3", "amps": "lots"}]}],
            "rooms": [{"name": "Den", "width": 14, "depth": 12}, {"name": "Hall", "width": 120, "depth": 40, "doors": [{"wall": "up", "at": 10}]},
                      {"name": "Nook", "outline": [[10, 0], [90, 0], [90, 80]]}],
            "devices": [{"room": "Hall", "kind": "outlet"}, {"name": "Lamp", "room": "Attic", "wall": "north", "at": 5}, {"name": "Fan", "breaker": "9"}]})
        self.assertEqual(error.status, 400)
        found = {problem["at"]: problem["message"] for problem in error.problems}
        self.assertIn("5/7", found["panels[0].breakers[0].position"])
        self.assertIn("24 spaces", found["panels[0].breakers[1].position"])
        self.assertIn("Did you mean amps?", found["panels[0].breakers[2].ampss"])
        self.assertIn("panels[0].breakers[3].amps", found)
        self.assertIn("write \"14'\"", found["rooms[0]"])
        self.assertIn("north, east, south, west", found["rooms[1].doors[0].wall"])
        self.assertIn("subtract", found["rooms[2].outline"])
        self.assertIn("told apart", found["devices[0]"])
        self.assertIn("no plan", found["devices[1]"])
        self.assertIn("has no circuit", found["devices[2].breaker"])
        self.assertEqual(refusal(empty_home(), {}).status, 400)
        self.assertEqual(refusal(empty_home(), {"room": []}).status, 400)

    def test_breaker_positions_decide_type_and_voltage(self):
        home, _ = apply(empty_home(), {"panels": [{"name": "Main panel", "breakers": [
            {"position": 1, "amps": "20A", "circuit": "Fridge"}, {"position": "4-2", "amps": 30, "circuit": "Dryer", "wire": "10/2"},
            {"position": "3A", "amps": 15, "circuit": "Hall"}, {"position": "3b", "amps": 15},
            {"position": "5a", "circuit": "Den"}, {"position": "5b/7a", "amps": 40, "circuit": "Range"}, {"position": "7b", "circuit": ""}]}]})
        panel = home["panels"][0]
        self.assertEqual(panel["types"], {"2": "double", "3": "tandem", "5": "quad"})
        self.assertEqual(panel["ratings"], {"1": 20, "2/4": 30, "3a": 15, "3b": 15, "5b/7a": 40})
        self.assertEqual({c["assignment"]: (c["name"], c["voltage"], c["gauge"]) for c in panel["circuits"]},
                         {"1": ("Fridge", 120, ""), "2/4": ("Dryer", 240, "10"), "3a": ("Hall", 120, ""), "5a": ("Den", 120, ""), "5b/7a": ("Range", 240, ""), "7b": ("", 120, "")})
        self.assertTrue(all(c["verification"]["status"] == "unverified" for c in panel["circuits"]))
        # Reading one half of a four-circuit breaker again leaves it as it is.
        again, _ = apply(home, {"panels": [{"breakers": [{"position": "5a", "amps": 20}, {"position": "7b", "circuit": ""}]}]})
        self.assertEqual(again["panels"][0]["types"], panel["types"])

    def test_correcting_labels_keeps_devices_with_their_circuit(self):
        home, _ = apply(empty_home(), {"panels": [{"name": "Main panel", "breakers": [{"position": "1", "amps": 20, "circuit": "Dishwasher"}, {"position": "3", "amps": 15, "circuit": "Lights"},
                                                                                     {"position": "5", "amps": 15, "circuit": "Bedrom"}]}],
                                       "devices": [{"name": "Dishwasher", "breaker": "1"}, {"name": "Lamp", "breaker": "3"}, {"name": "Bed left", "breaker": "5"}]})
        home["panels"][0]["points"][0]["verification"] = {"status": "confirmed", "verifiedAt": "2026-12-01T12:00:00.000Z", "verifiedBy": "me"}

        def fed(home):
            panel = home["panels"][0]
            return {p["name"]: next((c["assignment"] for c in panel["circuits"] if c["id"] == p["circuitId"]), None) for p in panel["points"]}
        swapped, _ = apply(home, {"panels": [{"breakers": [{"position": "1", "circuit": "Lights"}, {"position": "3", "circuit": "Dishwasher"}, {"position": "5", "circuit": "Bedroom"}]}]})
        self.assertEqual(fed(swapped), {"Dishwasher": "3", "Lamp": "1", "Bed left": "5"})
        self.assertEqual(swapped["panels"][0]["points"][0]["verification"]["status"], "needs-recheck")
        self.assertEqual(len(swapped["panels"][0]["circuits"]), 3)
        # A tandem takes the space. The circuit that was there is kept, without a breaker.
        split, result = apply(home, {"panels": [{"breakers": [{"position": "1a", "circuit": "Hall"}, {"position": "1b", "circuit": "Bath"}]}]})
        self.assertEqual(fed(split)["Dishwasher"], "")
        self.assertTrue(any("Dishwasher" in item["message"] for item in result["warnings"]))
        cleared, _ = apply(home, {"panels": [{"breakers": [{"position": "3", "amps": None, "circuit": None}]}]})
        self.assertEqual(fed(cleared)["Lamp"], "")
        self.assertNotIn("3", cleared["panels"][0]["ratings"])

    def test_subpanels_and_devices_on_two_panels(self):
        home, _ = apply(empty_home(), {"panels": [
            {"name": "Shed", "spaces": 12, "fed_by": "2/4", "breakers": [{"position": "1", "amps": 15, "circuit": "Shed lights"}]},
            {"name": "Main panel", "spaces": 40, "breakers": [{"position": "2/4", "amps": 60}, {"position": "1", "amps": 20, "circuit": "Porch"}]}]})
        main, shed = home["panels"]
        self.assertEqual((shed["kind"], shed["parentPanelId"], main["name"], main["spaces"]), ("sub", main["id"], "Main panel", 40))
        self.assertEqual(next(c["name"] for c in main["circuits"] if c["id"] == shed["parentCircuitId"]), "Shed")
        self.assertIn("panel", refusal(home, {"devices": [{"name": "Bulb", "breaker": "1"}]}).problems[0]["at"])
        home, _ = apply(home, {"devices": [{"name": "Bulb", "panel": "Main panel", "breaker": "1", "protection": "gfci"}]})
        moved, result = apply(home, {"devices": [{"name": "Bulb", "panel": "Shed", "breaker": "1"}]})
        self.assertEqual([len(p["points"]) for p in moved["panels"]], [0, 1])
        self.assertEqual(moved["panels"][1]["points"][0]["protection"]["devicePointId"], moved["panels"][1]["points"][0]["id"])
        self.assertEqual(result["devices"][0]["id"], "%d-1" % shed["id"])
        self.assertIn("feeds another", refusal(moved, {"delete": {"panels": ["Main panel"]}}).problems[0]["message"])

    def test_rooms_join_and_repeat_without_drifting(self):
        rooms = [{"name": "Kitchen", "floor": "1st floor", "x": 0, "y": 0, "width": "14'", "depth": "12'", "doors": [{"wall": "east", "at": 100, "hinge": "south"}]},
                 {"name": "Dining", "floor": "1st floor", "x": 173, "y": 2, "width": 130, "depth": 140},
                 {"name": "Living", "floor": "1st floor", "x": 1, "y": 149, "width": 300, "depth": 200},
                 {"name": "Bath", "floor": "2nd floor", "x": 0, "y": 0, "width": 60, "depth": 96}]
        home, result = apply(empty_home(), {"rooms": rooms})
        self.assertEqual(result["review"]["problems"], [])
        first, second = home["floors"]
        self.assertEqual((first["name"], second["name"], len(second["joins"])), ("1st floor", "2nd floor", 0))
        self.assertEqual(sorted(j["kind"] for j in first["joins"]), ["line", "line", "wall"])
        self.assertEqual(apply(home, {"rooms": rooms})[0], home)
        book = Book(home)
        fits = book.fits(first)
        self.assertLess(max(agent_api.join_gap(first, join, book.plans(), fits) for join in first["joins"]), 1)
        self.assertEqual(home["rooms"][0]["doors"], [{"id": 1, "wall": 2, "at": 100, "width": 32, "flip": 1}])
        # A room placed somewhere else lets go of the walls it shared.
        apart, _ = apply(home, {"rooms": [{"name": "Living", "x": 1, "y": 400}]})
        self.assertEqual(len(apart["floors"][0]["joins"]), 1)
        overlap = apply(home, {"rooms": [{"name": "Dining", "x": 60, "y": 0}]})[1]
        self.assertTrue(any("overlap" in problem for problem in overlap["review"]["problems"]))

    def test_new_room_size_carries_what_is_in_it(self):
        home, _ = apply(empty_home(), {"rooms": [{"name": "Kitchen", "width": 120, "depth": 120, "doors": [{"wall": "south", "at": 60, "width": 30}], "counters": [{"x": 0, "y": 0, "width": 60, "depth": 25}]}],
                                       "devices": [{"room": "Kitchen", "kind": "outlet", "wall": "east", "at": 60}]})
        wider, result = apply(home, {"rooms": [{"name": "Kitchen", "width": 240}]})
        room = wider["rooms"][0]
        self.assertEqual(wider["panels"][0]["points"][0]["spot"], {"x": 240, "y": 60})
        self.assertEqual((room["doors"][0]["at"], room["counters"][0]["w"], [w["id"] for w in room["walls"]]), (120, 120, [1, 2, 3, 4]))
        self.assertTrue(result["warnings"])
        ell, result = apply(home, {"rooms": [{"name": "Kitchen", "outline": [[0, 0], [200, 0], [200, 60], [120, 60], [120, 120], [0, 120]]}]})
        self.assertEqual(len(ell["rooms"][0]["walls"]), 6)
        self.assertEqual(ell["rooms"][0]["doors"], [])
        self.assertTrue(any("doors" in item["message"] for item in result["warnings"]))
        self.assertIn("2 walls on that side", refusal(ell, {"devices": [{"room": "Kitchen", "kind": "outlet", "wall": "south", "at": 10}]}).problems[0]["message"])
        placed, _ = apply(ell, {"devices": [{"room": "Kitchen", "kind": "switch", "wall": 3, "at": 10}]})
        self.assertEqual(placed["panels"][0]["points"][1]["spot"], {"x": 130, "y": 60})
        self.assertIn("crosses", refusal(home, {"rooms": [{"name": "Star", "outline": [[0, 0], [100, 100], [100, 0], [0, 100]]}]}).problems[0]["message"])

    def test_doors_of_any_kind_and_windows(self):
        doors = [{"wall": "south", "at": 60, "width": 96, "type": "sliding"}, {"wall": "east", "at": 30, "width": 50, "type": "single", "hinge": "north", "swing": "out"},
                 {"wall": "east", "at": 90, "width": 40, "type": "double", "swing": "in"}, {"wall": "west", "at": "middle", "width": 60}]
        windows = [{"wall": "north", "at": 40, "width": 30}, {"wall": "north", "at": "8'"}]
        home, _ = apply(empty_home(), {"rooms": [{"name": "Den", "width": 120, "depth": 120, "doors": doors, "windows": windows}]})
        saved = home["rooms"][0]["doors"]
        self.assertEqual([door.get("kind") for door in saved], ["sliding", "single", "double", None, "window", "window"])
        view = Book(home).room_view(home["rooms"][0])
        self.assertEqual(view["doors"], [*doors[:3], {"wall": "west", "at": 60, "width": 60, "type": "double", "swing": "in"}])
        self.assertEqual(view["windows"], [windows[0], {"wall": "north", "at": 96, "width": 36}])
        # Sending either list again changes nothing, and leaves the other list alone.
        for key in ("doors", "windows"):
            self.assertEqual(apply(home, {"rooms": [{"name": "Den", key: view[key]}]})[0], home)
        fewer, _ = apply(home, {"rooms": [{"name": "Den", "windows": view["windows"][1:]}]})
        self.assertEqual([door["id"] for door in fewer["rooms"][0]["doors"]], [1, 2, 3, 4, 6])
        more, _ = apply(home, {"rooms": [{"name": "Den", "windows": [*view["windows"], {"wall": "west", "at": 12, "width": 20}]}]}, ADD_ONLY)
        self.assertEqual([door["id"] for door in more["rooms"][0]["doors"]], [1, 2, 3, 4, 5, 6, 7])
        opening, _ = apply(home, {"rooms": [{"name": "Den", "doors": [{"wall": "south", "at": 60, "width": 96, "opening": True}]}]})
        self.assertEqual([door.get("open") for door in opening["rooms"][0]["doors"]], [None, None, True])
        self.assertIn("single, double, sliding or opening", refusal(home, {"rooms": [{"name": "Den", "doors": [{"wall": "south", "at": 60, "type": "glass"}]}]}).problems[0]["message"])
        self.assertIn("12 to 120", refusal(home, {"rooms": [{"name": "Den", "windows": [{"wall": "south", "at": 60, "width": 150}]}]}).problems[0]["message"])
        self.assertTrue(agent_api.draw(Book(home), room=home["rooms"][0]).startswith(b"\x89PNG"))

    def test_devices_are_recognised_instead_of_added_twice(self):
        room = {"rooms": [{"name": "Den", "width": 120, "depth": 120}]}
        home, _ = apply(empty_home(), {**room, "devices": [{"room": "den", "kind": "outlet", "wall": "north", "at": 30}, {"room": "Den", "kind": "outlet", "wall": "north", "at": 32},
                                                          {"room": "Den", "kind": "outlet", "wall": "west", "at": "middle"}]})
        points = home["panels"][0]["points"]
        self.assertEqual([(p["room"], p["number"], p["name"]) for p in points], [("Den", 1, ""), ("Den", 2, ""), ("Den", 3, "")])
        # Naming one later fills in the one that is already at that place.
        named, result = apply(home, {"devices": [{"room": "Den", "kind": "outlet", "name": "By the window", "wall": "west", "at": 62}]}, ADD_ONLY)
        self.assertEqual([p["name"] for p in named["panels"][0]["points"]], ["", "", "By the window"])
        self.assertEqual(result["summary"]["devices"], {"changed": 1})
        by_id, _ = apply(named, {"devices": [{"id": "77-3", "name": "Window", "notes": "Low", "wall": "west", "at": 100}]})
        self.assertEqual((by_id["panels"][0]["points"][2]["name"], by_id["panels"][0]["points"][2]["spot"]), ("Window", {"x": 0, "y": 100}))
        self.assertIn("own top-left corner", refusal(home, {"devices": [{"room": "Den", "name": "Lamp", "x": 500, "y": 20}]}).problems[0]["message"])

    def test_appliances_go_by_their_icon(self):
        spec = {"room": "Kitchen", "icon": "dishwasher", "wall": "north", "at": 30, "panel": "Main panel", "breaker": "1"}
        home = apply(empty_home(), EXAMPLE)[0]
        first = apply(home, {"devices": [spec, {"room": "Kitchen", "kind": "other", "wall": "north", "at": 60}]})[0]
        self.assertEqual(apply(first, {"devices": [spec]})[0], first)
        book = Book(first)
        found = {d["label"]: d for d in book.describe()["devices"] if d["kind"] == "other" and not d["name"]}
        self.assertEqual({key: d.get("icon") for key, d in found.items()}, {"Kitchen dishwasher": "dishwasher", "Kitchen device 1": None})
        # What GET returns goes straight back, a second one gets a number, and another icon counts from the start.
        self.assertEqual(apply(first, json.loads(json.dumps(book.describe())), ADD_ONLY)[0], first)
        second = apply(first, {"devices": [{**spec, "at": 100}, {"id": found["Kitchen device 1"]["id"], "icon": "fan"}]})[0]
        labels = {agent_api.label_of(p) for _, p in Book(second).points_in("Kitchen") if p.get("kind") == "other"}
        self.assertEqual(labels, {"Kitchen dishwasher", "Kitchen dishwasher 2", "Kitchen fan"})
        dish = found["Kitchen dishwasher"]["id"]
        for change, label, icon in (({"icon": None}, "Kitchen device 1", None), ({"kind": "light"}, "Kitchen light 1", None), ({"icon": "ev-charger"}, "Kitchen EV charger", "ev-charger"),
                                    ({"notes": "Under the counter"}, "Kitchen dishwasher", "dishwasher")):
            changed = Book(apply(second, {"devices": [{"id": dish, **change}]})[0])
            point = Update(changed.home, ALL).device_by_id(dish, "")[1]
            self.assertEqual((agent_api.label_of(point), point.get("icon")), (label, icon))
        for spec, field in (({"icon": "toaster"}, "icon"), ({"icon": 5}, "icon"), ({"icon": "fan", "kind": "light"}, "icon")):
            self.assertIn(field, json.dumps(refusal(home, {"devices": [{"room": "Kitchen", "wall": "north", "at": 30, **spec}]}).problems))
        point = {**first["panels"][0]["points"][-1], "icon": "toaster"}
        with self.assertRaises(Exception):
            validate_home({**first, "panels": [{**first["panels"][0], "points": [point]}, *first["panels"][1:]]})

    def test_devices_on_a_wall_inside_a_room_have_a_side(self):
        room = {"name": "Bedroom", "floor": "1", "x": 0, "y": 0, "width": 200, "depth": 120, "extra_walls": [[60, 0, 60, 120]]}
        both = [{"room": "Bedroom", "kind": "outlet", "wall": 5, "at": 40, "faces": way} for way in ("west", "east")]
        home, result = apply(empty_home(), {"rooms": [room], "devices": both + [{"room": "Bedroom", "kind": "outlet", "wall": "east", "at": 40}]})
        self.assertEqual(result["warnings"], [])
        self.assertEqual([p["spot"] for p in home["panels"][0]["points"]], [{"x": 60, "y": 40, "face": "west"}, {"x": 60, "y": 40, "face": "east"}, {"x": 200, "y": 40}])
        seen = Book(home).describe()
        self.assertEqual([d.get("faces") for d in seen["devices"]], ["west", "east", None])
        # Either one alone is recognised by its side, and the whole home can be sent back.
        self.assertEqual(apply(home, {"devices": both[1:]})[0], home)
        self.assertEqual(apply(home, seen)[0], home)
        # Without a side it picks one and says so. Moving the wall keeps the sides.
        guessed, result = apply(home, {"devices": [{"room": "Bedroom", "kind": "switch", "wall": 5, "at": 90}]})
        self.assertIn("either side", result["warnings"][0]["message"])
        self.assertEqual(guessed["panels"][0]["points"][-1]["spot"]["face"], "east")
        wider, _ = apply(home, {"rooms": [{"name": "Bedroom", "width": 240}]})
        self.assertEqual([p["spot"].get("face") for p in wider["panels"][0]["points"]], ["west", "east", None])
        self.assertIn("west", refusal(home, {"devices": [{**both[0], "faces": "north"}]}).problems[0]["message"])
        self.assertIn("north, east", refusal(home, {"devices": [{**both[0], "faces": "up"}]}).problems[0]["message"])

    def test_devices_can_be_on_the_outside_of_a_wall(self):
        def device(**fields):
            return {"room": "Garage", "kind": "outlet", "wall": "south", **fields}
        room = {"name": "Garage", "floor": "1", "x": 0, "y": 0, "width": 200, "depth": 120}
        home, result = apply(empty_home(), {"rooms": [room], "devices": [device(at=40), device(at=40, faces="south"), device(at=90, faces="north")]})
        self.assertEqual([p["spot"] for p in home["panels"][0]["points"]], [{"x": 40, "y": 120}, {"x": 40, "y": 120, "face": "south"}, {"x": 90, "y": 120}])
        self.assertEqual([w["at"] for w in result["warnings"]], ["devices[1]"])
        self.assertIn("outside of Garage", result["warnings"][0]["message"])
        seen = Book(home).describe()
        self.assertEqual([d.get("faces") for d in seen["devices"]], [None, "south", None])
        again, result = apply(home, seen)
        self.assertEqual((again, result["warnings"]), (home, []))
        # Back to back they are told apart by side, and one keeps its side when it moves along the wall.
        named, _ = apply(home, {"devices": [device(at=40, faces="south", name="Porch")]})
        self.assertEqual([p["name"] for p in named["panels"][0]["points"]], ["", "Porch", ""])
        moved, _ = apply(home, {"devices": [{"id": seen["devices"][1]["id"], "wall": "south", "at": 60}]})
        self.assertEqual(moved["panels"][0]["points"][1]["spot"], {"x": 60, "y": 120, "face": "south"})
        inside, _ = apply(home, {"devices": [{"id": seen["devices"][1]["id"], "wall": "south", "at": 60, "faces": "north"}]})
        self.assertEqual(inside["panels"][0]["points"][1]["spot"], {"x": 60, "y": 120})

    def test_switches_are_linked_to_what_they_control(self):
        base = {"panels": [{"name": "Main panel", "spaces": 20, "breakers": [{"position": "1", "amps": 15, "circuit": "Lights"}, {"position": "3", "amps": 20, "circuit": "Outlets"}]}],
                "rooms": [{"name": "Hall", "width": 120, "depth": 96}, {"name": "Den", "width": 120, "depth": 96}]}
        light = {"room": "Hall", "kind": "light", "name": "Ceiling light", "x": 60, "y": 48, "breaker": "1", "switched_by": ["Door switch", "stair switch"]}
        switches = [{"room": "Hall", "kind": "switch", "name": "Door switch", "wall": "north", "at": 20, "breaker": "1"},
                    {"room": "Hall", "kind": "switch", "name": "Stair switch", "wall": "south", "at": 20, "breaker": "1"}]
        # A switch can come later in the request than what it controls.
        document = {**base, "devices": [light, *switches]}
        home, result = apply(empty_home(), document)
        points = {p["name"]: p for p in home["panels"][0]["points"]}
        self.assertEqual(points["Ceiling light"]["switches"], [points["Door switch"]["link"], points["Stair switch"]["link"]])
        self.assertEqual((result["warnings"], len(set(points["Ceiling light"]["switches"]))), ([], 2))
        self.assertEqual(result["summary"]["devices"], {"added": 3})
        again, repeat = apply(home, document, ADD_ONLY)
        self.assertEqual((again, repeat["summary"]["devices"]), (home, {"unchanged": 3}))
        described = Book(home).describe()
        seen = {d["name"]: d for d in described["devices"]}
        self.assertEqual(seen["Ceiling light"]["switched_by"], [seen["Door switch"]["id"], seen["Stair switch"]["id"]])
        self.assertNotIn("switched_by", seen["Door switch"])
        self.assertEqual(apply(home, json.loads(json.dumps(described)), ())[0], home, "what GET returns can be sent back")
        # Adding a switch only adds. Taking one off, or all of them, is a change.
        den = {"devices": [{"room": "Den", "kind": "switch", "wall": "north", "at": 30}, {"room": "Den", "kind": "light", "name": "Fan light", "x": 9, "y": 9, "switched_by": ["Switch 1"]},
                           {"room": "Hall", "name": "Ceiling light", "switched_by": ["Door switch", "Stair switch", "Den switch 1"]}]}
        more, result = apply(home, den, ADD_ONLY)
        self.assertIn("switched_by Door switch, Stair switch → Door switch, Stair switch, Den switch 1", result["changes"][-1])
        less = {"devices": [{"room": "Hall", "name": "Ceiling light", "switched_by": "Hall: Door switch"}]}
        self.assertIn("switched_by", refusal(more, less, ADD_ONLY).problems[0]["at"])
        self.assertEqual(len(next(p for p in apply(more, less)[0]["panels"][0]["points"] if p["name"] == "Ceiling light")["switches"]), 1)
        self.assertNotIn("switches", next(p for p in apply(more, {"devices": [{"room": "Hall", "name": "Ceiling light", "switched_by": None}]})[0]["panels"][0]["points"] if p["name"] == "Ceiling light"))
        # A switch on another breaker is pointed out once, not corrected.
        moved, result = apply(home, {"devices": [{"room": "Hall", "name": "Door switch", "breaker": "3"}]})
        self.assertEqual(len(result["warnings"]), 1)
        self.assertIn("“Ceiling light” is on breaker 1, but its switch “Door switch” is on breaker 3.", result["warnings"][0]["message"])
        self.assertEqual(apply(moved, {"devices": [{"room": "Hall", "name": "Door switch", "breaker": "3"}]})[1]["warnings"], [])
        # A deleted switch, or one that became something else, controls nothing.
        for document in ({"delete": {"devices": [seen["Door switch"]["id"]]}}, {"devices": [{"id": seen["Door switch"]["id"], "kind": "outlet"}]}):
            gone = Book(apply(home, document)[0])
            self.assertEqual(next(d for d in gone.describe()["devices"] if d["name"] == "Ceiling light")["switched_by"], [seen["Stair switch"]["id"]])
        for device, words in (({"room": "Hall", "name": "Ceiling light", "switched_by": ["Dor switch"]}, "Close matches: “Hall: Door switch”"),
                              ({"room": "Hall", "name": "Ceiling light", "switched_by": ["Ceiling light"]}, "is not a switch but a light"),
                              ({"room": "Hall", "name": "Door switch", "switched_by": ["Stair switch"]}, "This is a switch itself"),
                              ({"room": "Hall", "name": "Ceiling light", "switched_by": [7]}, "No switch is called"),
                              ({"room": "Hall", "name": "Ceiling light", "switched_by": ["Door switch"] * 13}, "up to 12 switches"),
                              ({"room": "Hall", "name": "Door switch", "controls": ["Ceiling light"]}, "Links go the other way")):
            self.assertIn(words, refusal(home, {"devices": [device]}).problems[0]["message"])
        twins, _ = apply(home, {"devices": [{"room": "Den", "kind": "switch", "name": "Door switch", "wall": "north", "at": 30}, {"room": "Den", "kind": "light", "name": "Lamp", "x": 50, "y": 50, "switched_by": ["Door switch"]}]})
        lamp = next(d for d in Book(twins).describe()["devices"] if d["name"] == "Lamp")
        self.assertNotEqual(lamp["switched_by"], [seen["Door switch"]["id"]], "the one in the same room comes first")
        self.assertIn("2 switches are called", refusal(twins, {"devices": [{"kind": "light", "name": "Loose", "switched_by": ["Door switch"]}]}).problems[0]["message"])

    def test_the_halves_of_an_outlet_can_differ(self):
        base = {"panels": [{"name": "Main panel", "spaces": 20, "breakers": [{"position": str(n), "amps": 15, "circuit": name} for n, name in ((1, "Lights"), (3, "Outlets"), (5, "Bath"))]}],
                "rooms": [{"name": "Den", "width": 120, "depth": 96}]}
        switch = {"room": "Den", "kind": "switch", "name": "Lamp switch", "wall": "north", "at": 20, "breaker": "1"}
        outlet = {"room": "Den", "kind": "outlet", "name": "By the door", "wall": "north", "at": 60, "breaker": "3"}

        def den(home):
            return next(p for p in home["panels"][0]["points"] if p["name"] == "By the door")

        def seen(home):
            return next(d for d in Book(home).describe()["devices"] if d["name"] == "By the door")
        document = {**base, "devices": [switch, {**outlet, "bottom": {"breaker": "1", "switched_by": ["Lamp switch"]}}]}
        home, result = apply(empty_home(), document)
        point, circuits = den(home), {c["assignment"]: c["id"] for c in home["panels"][0]["circuits"]}
        self.assertEqual((point["circuitId"], point["bottom"]["circuitId"], point.get("switches"), len(point["bottom"]["switches"])), (circuits["3"], circuits["1"], None, 1))
        self.assertEqual((result["warnings"], seen(home)["breaker"], seen(home)["bottom"]["breaker"]), ([], "3", "1"))
        self.assertEqual({b["position"]: b.get("devices") for b in Book(home).describe()["panels"][0]["breakers"]}, {"1": 2, "3": 1, "5": 0})
        self.assertEqual(apply(home, document, ADD_ONLY)[0], home)
        self.assertEqual(apply(home, json.loads(json.dumps(Book(home).describe())), ())[0], home)
        self.assertNotIn("devices_without_a_breaker", Book(home).review()["to_do"])
        # Only the top half is switched. The bottom one is on the same breaker, always on.
        top, _ = apply(empty_home(), {**base, "devices": [switch, {**outlet, "switched_by": ["Lamp switch"], "bottom": {}}]})
        self.assertEqual((den(top)["bottom"], len(den(top)["switches"])), ({"circuitId": den(top)["circuitId"]}, 1))
        # One half without a breaker is still to do, and a change of breaker takes along a half that was on the same one.
        half, _ = apply(home, {"devices": [{"room": "Den", "name": "By the door", "bottom": {"breaker": None}}]})
        self.assertEqual(Book(half).review()["to_do"]["devices_without_a_breaker"], ["Den: By the door (bottom half)"])
        both, _ = apply(top, {"devices": [{"room": "Den", "name": "By the door", "breaker": "5"}]})
        self.assertEqual([seen(both)["breaker"], seen(both)["bottom"]["breaker"]], ["5", "5"])
        own, _ = apply(home, {"devices": [{"room": "Den", "name": "By the door", "breaker": "5"}]})
        self.assertEqual([seen(own)["breaker"], seen(own)["bottom"]["breaker"]], ["5", "1"])
        # Two halves that are alike are one outlet again.
        for bottom in (None, {"breaker": "3", "switched_by": []}):
            self.assertNotIn("bottom", den(apply(home, {"devices": [{"room": "Den", "name": "By the door", "bottom": bottom}]})[0]))
        self.assertNotIn("bottom", den(apply(home, {"devices": [{"room": "Den", "name": "By the door", "kind": "other"}]})[0]))
        # Splitting an outlet that has a breaker changes what was recorded. Adding a switch to one half doesn't.
        whole, _ = apply(empty_home(), {**base, "devices": [switch, outlet]})
        self.assertIn("already on a breaker", refusal(whole, {"devices": [{"room": "Den", "name": "By the door", "bottom": {"breaker": "1"}}]}, ADD_ONLY).problems[0]["message"])
        split, result = apply(whole, {"devices": [{"room": "Den", "name": "By the door", "bottom": {"switched_by": ["Lamp switch"]}}]}, ADD_ONLY)
        self.assertEqual(den(split)["bottom"]["circuitId"], circuits["3"])
        self.assertIn("bottom nothing → breaker 3, switched by Lamp switch", result["changes"][0])
        self.assertIn("(bottom half) is on breaker 3, but its switch", result["warnings"][0]["message"])
        # Whatever switched all of it keeps switching the bottom half when only its breaker is sent.
        switched, _ = apply(whole, {"devices": [{"room": "Den", "name": "By the door", "switched_by": ["Lamp switch"]}]})
        self.assertEqual(len(den(apply(switched, {"devices": [{"room": "Den", "name": "By the door", "bottom": {"breaker": "1"}}]})[0])["bottom"]["switches"]), 1)
        # Deleting a circuit or moving to another panel leaves no half behind on it.
        cleared, result = apply(home, {"delete": {"circuits": [{"breaker": "1"}]}})
        self.assertIsNone(den(cleared)["bottom"]["circuitId"])
        self.assertIn("2 devices no longer have a breaker", result["changes"][0])
        sub = {"panels": [{"name": "Shed", "spaces": 8, "fed_by": {"panel": "Main panel"}, "breakers": [{"position": "1", "amps": 15, "circuit": "Shed outlets"}]}]}
        away, _ = apply(home, {**sub, "devices": [{"id": seen(home)["id"], "panel": "Shed", "breaker": "1"}]})
        point = next(p for p in away["panels"][1]["points"] if p["name"] == "By the door")
        self.assertIsNone(point["bottom"]["circuitId"])
        self.assertIn("same panel", refusal(home, {**sub, "devices": [{"id": seen(home)["id"], "bottom": {"panel": "Shed", "breaker": "1"}}]}).problems[0]["message"])
        self.assertIn("Only an outlet", refusal(home, {"devices": [{"room": "Den", "name": "Lamp switch", "bottom": {}}]}).problems[0]["message"])
        self.assertTrue(agent_api.draw(Book(home), room=Book(home).rooms[0]).startswith(b"\x89PNG"))

    def test_heights_of_the_room_are_optional_and_stay(self):
        room = {"name": "Den", "width": 120, "depth": 96, "doors": [{"wall": "east", "at": 40}], "windows": [{"wall": "north", "at": 60, "width": 40}], "counters": [{"x": 0, "y": 71, "width": 60, "depth": 25}]}
        home, _ = apply(empty_home(), {"rooms": [room]})
        self.assertEqual([key for item in [home["rooms"][0]] + home["rooms"][0]["doors"] + home["rooms"][0]["counters"] for key in item if key in ("top", "bottom", "ceiling")], [])
        high = {**room, "ceiling": "9'", "doors": [{**room["doors"][0], "height": 84}], "windows": [{**room["windows"][0], "top": 90, "bottom": 24}], "counters": [{**room["counters"][0], "height": 40}]}
        measured, result = apply(home, {"rooms": [high]}, ADD_ONLY)
        plan = measured["rooms"][0]
        door, window = plan["doors"]
        self.assertEqual((plan["ceiling"], door["top"], window["top"], window["bottom"], plan["counters"][0]["top"]), (108, 84, 90, 24, 40))
        self.assertIn("ceiling nothing → 108", result["changes"][0])
        self.assertIn("windows changed", result["changes"][0])
        view = Book(measured).describe()["rooms"][0]
        self.assertEqual((view["ceiling"], view["doors"][0]["height"], view["windows"][0]["bottom"], view["counters"][0]["height"]), (108, 84, 24, 40))
        self.assertEqual(apply(measured, json.loads(json.dumps({"rooms": [view]})), ())[0], measured)
        # Sent again without heights, everything keeps them, also what got a little wider. null takes one off.
        self.assertEqual(apply(measured, {"rooms": [room]})[0], measured)
        wider = apply(measured, {"rooms": [{"name": "Den", "windows": [{"wall": "north", "at": 62, "width": 48}], "counters": [{"x": 0, "y": 71, "width": 80, "depth": 25}]}]})[0]["rooms"][0]
        self.assertEqual((wider["doors"][1]["bottom"], wider["doors"][1]["width"], wider["counters"][0]["top"]), (24, 48, 40))
        usual = apply(measured, {"rooms": [{"name": "Den", "ceiling": None, "windows": [{"wall": "north", "at": 60, "width": 40, "top": None}]}]})[0]["rooms"][0]
        self.assertEqual((usual.get("ceiling"), usual["doors"][1].get("top"), usual["doors"][1]["bottom"]), (None, None, 24))
        for change, words in (({"windows": [{**room["windows"][0], "top": 30}]}, "at least 6 inches above its bottom, which is at 36 until you send it"), ({"windows": [{**room["windows"][0], "height": 30}]}, "Unknown field"),
                              ({"doors": [{**room["doors"][0], "height": 400}]}, "Expected 1 to 240 inches"), ({"ceiling": 10}, "Expected 48 to 240 inches"), ({"ceiling": "high"}, "is not a length")):
            self.assertIn(words, refusal(home, {"rooms": [{"name": "Den", **change}]}).problems[0]["message"])
        self.assertIn("above its ceiling at 96", apply(home, {"rooms": [{"name": "Den", "windows": [{**room["windows"][0], "top": 110}]}]})[1]["warnings"][0]["message"])
        # Overwriting one that was recorded takes the change privilege.
        self.assertIn("already has windows", refusal(measured, {"rooms": [{"name": "Den", "windows": [{**room["windows"][0], "bottom": 30}]}]}, ADD_ONLY).problems[0]["message"])

    def test_half_walls_end_below_the_ceiling(self):
        den = {"name": "Den", "width": 120, "depth": 96, "extra_walls": [[60, 40, 60, 96]], "doors": [{"wall": "east", "at": 40}]}
        home, _ = apply(empty_home(), {"rooms": [den]})
        self.assertNotIn("half_walls", Book(home).describe()["rooms"][0])
        half = {"rooms": [{"name": "Den", "half_walls": [{"wall": 5, "height": 42}, {"wall": "south", "height": "3'"}]}]}
        low, result = apply(home, half, ADD_ONLY)
        self.assertEqual([wall.get("top") for wall in low["rooms"][0]["walls"]], [None, None, 36, None, 42])
        self.assertIn("half_walls", result["changes"][0])
        view = Book(low).describe()["rooms"][0]
        self.assertEqual((view["half_walls"], [wall.get("height") for wall in view["walls"]]), ([{"wall": "south", "height": 36}, {"wall": 5, "height": 42}], [None, None, 36, None, 42]))
        self.assertEqual(apply(low, json.loads(json.dumps({"rooms": [view]})), ())[0], low)
        # Another size and the same inside wall keep them. A list replaces the one before.
        self.assertEqual([wall.get("top") for wall in apply(low, {"rooms": [{"name": "Den", "width": 140}]})[0]["rooms"][0]["walls"]], [None, None, 36, None, 42])
        self.assertEqual(apply(low, {"rooms": [{"name": "Den", "extra_walls": [[60, 40, 60, 96]]}]})[0], low)
        self.assertEqual(apply(low, {"rooms": [{"name": "Den", "half_walls": []}]})[0], home)
        self.assertIn("already has half_walls", refusal(low, {"rooms": [{"name": "Den", "half_walls": []}]}, ADD_ONLY).problems[0]["message"])
        self.assertIn("Send half_walls again", apply(low, {"rooms": [{"name": "Den", "outline": [[0, 0], [120, 0], [120, 50], [90, 50], [90, 96], [0, 96]]}]})[1]["warnings"][1]["message"])
        for item, words in (({"wall": 5}, "Say how high"), ({"wall": 5, "height": 96}, "not below the ceiling"), ({"wall": 5, "height": 4}, "Expected 12 to 240 inches"), ({"wall": 9, "height": 42}, "no such wall"), ({"wall": 5, "height": 42, "top": 1}, "Unknown field")):
            self.assertIn(words, refusal(home, {"rooms": [{"name": "Den", "half_walls": [item]}]}).problems[0]["message"])
        self.assertIn("in the list twice", refusal(home, {"rooms": [{"name": "Den", "half_walls": [{"wall": 5, "height": 42}] * 2}]}).problems[0]["message"])
        self.assertIn("above its half wall of 42", apply(home, {"rooms": [{"name": "Den", "half_walls": [{"wall": "east", "height": 42}]}]})[1]["warnings"][0]["message"])
        gap = lambda **more: {"rooms": [{"name": "Den", "half_walls": [{"wall": "east", "height": 42}], "doors": [{"wall": "east", "at": 40, "width": 36, "type": "opening", **more}]}]}
        self.assertFalse(any("half wall" in warning["message"] for warning in apply(home, gap())[1]["warnings"]), "an opening ends where its wall does")
        self.assertTrue(any("above its half wall" in warning["message"] for warning in apply(home, gap(height=80))[1]["warnings"]))
        # One side of a room in two parts, of which one is lower.
        split, _ = apply(empty_home(), {"rooms": [{"name": "Hall", "outline": [[0, 0], [60, 0], [120, 0], [120, 96], [0, 96]], "half_walls": [{"wall": 2, "height": 42}]}]})
        self.assertEqual([(wall["x1"], wall["x2"], wall.get("top")) for wall in split["rooms"][0]["walls"][:2]], [(0, 60, None), (60, 120, 42)])

        def picture(home):
            return agent_api.draw(Book(home), room=Book(home).rooms[0])
        self.assertFalse(picture(low) == picture(home), "half walls look different")

    def test_spares_and_blank_spaces_are_not_missing_anything(self):
        def panel(*breakers):
            return {"panels": [{"name": "Main panel", "breakers": list(breakers)}]}
        home, _ = apply(empty_home(), panel({"position": "5a", "amps": 15, "circuit": "Hall"}, {"position": "5b", "amps": 15, "circuit": None}, {"position": "7", "amps": 20, "circuit": None}))
        self.assertEqual(Book(home).review()["to_do"]["breakers_without_a_circuit"], ["breaker 5b", "breaker 7"])
        marked, result = apply(home, panel({"position": "5b", "unused": "spare"}, {"position": "7", "unused": "spare"}, {"position": "9", "unused": "blank"}), ADD_ONLY)
        self.assertEqual(marked["panels"][0]["unused"], {"5b": "spare", "7": "spare", "9": "blank"})
        self.assertNotIn("breakers_without_a_circuit", Book(marked).review()["to_do"])
        view = Book(marked).describe()["panels"][0]
        self.assertEqual([(b["position"], b.get("unused"), b["amps"]) for b in view["breakers"]], [("5a", None, 15), ("5b", "spare", 15), ("7", "spare", 20), ("9", "blank", None)])
        self.assertEqual(apply(marked, json.loads(json.dumps({"panels": [view]})), ())[0], marked)
        # A circuit or null takes the mark away, and a blank space has no breaker.
        self.assertEqual(apply(marked, panel({"position": "5b", "circuit": "Attic"}, {"position": "9", "unused": None}))[0]["panels"][0]["unused"], {"7": "spare"})
        blank = apply(marked, panel({"position": "7", "unused": "blank"}))[0]["panels"][0]
        self.assertEqual((blank["unused"]["7"], "7" in blank["ratings"]), ("blank", False))
        self.assertEqual(apply(blank and {**marked, "panels": [blank]}, panel({"position": "7", "amps": 20}))[0]["panels"][0]["unused"], {"5b": "spare", "9": "blank"})
        for item, words in (({"position": "5a", "unused": "spare"}, "has a circuit"), ({"position": "5b", "unused": "blank"}, "single space"), ({"position": "9", "unused": "blank", "amps": 20}, "no amps"), ({"position": "9", "unused": "empty"}, "Expected spare")):
            self.assertIn(words, refusal(marked, panel(item)).problems[0]["message"])

    def test_circuits_can_have_an_icon_and_a_color(self):
        def panel(*breakers):
            return {"panels": [{"name": "Main panel", "breakers": list(breakers)}]}
        home = apply(empty_home(), panel({"position": "1", "circuit": "Kiln", "amps": 20}, {"position": "3", "circuit": "Range", "amps": 20}))[0]
        self.assertNotIn("icon", home["panels"][0]["circuits"][0])
        dressed, _ = apply(home, {"auto_colors": True, **panel({"position": "1", "icon": "furnace", "color": "red"}, {"position": "3", "color": "none"})})
        view = json.loads(json.dumps(Book(dressed).describe()))
        self.assertEqual((view["auto_colors"], [(b.get("icon"), b.get("color")) for b in view["panels"][0]["breakers"]]), (True, [("furnace", "red"), (None, "none")]))
        # What was read can be sent back, and nothing changes. Null goes by the name again.
        self.assertEqual(apply(dressed, {"auto_colors": view["auto_colors"], "panels": view["panels"]}, ())[0], dressed)
        plain = apply(dressed, {"auto_colors": False, **panel({"position": "1", "icon": None, "color": None})})[0]
        self.assertEqual(([key for key in ("icon", "color") if key in plain["panels"][0]["circuits"][0]], "autoColors" in plain), ([], False))
        for item, words in (({"position": "1", "icon": "rocket"}, "Expected one of"), ({"position": "1", "color": "#ff0000"}, "Expected one of"), ({"position": "5", "color": "red"}, "belong to a circuit")):
            self.assertIn(words, refusal(home, panel(item)).problems[0]["message"])
        self.assertIn("true or false", refusal(home, {"auto_colors": "yes"}).problems[0]["message"])

    def test_a_shed_keeps_its_distance_from_the_house(self):
        house = {"name": "Kitchen", "floor": "1", "x": 0, "y": 0, "width": 200, "depth": 120}
        home, result = apply(empty_home(), {"rooms": [house, {"name": "Shed", "floor": "1", "x": 900, "y": 300, "width": 120, "depth": 96}]})
        self.assertEqual((result["warnings"], result["review"]["problems"], home["floors"][0]["joins"]), ([], [], []))
        shed = next(r for r in Book(home).describe()["rooms"] if r["name"] == "Shed")
        self.assertEqual((shed["x"], shed["y"]), (900, 300))

    def test_privileges(self):
        home, _ = apply(empty_home(), EXAMPLE)
        self.assertEqual(refusal(home, {"rooms": [{"name": "Attic", "width": 200, "depth": 200}]}, ("panels", "change")).status, 403)
        self.assertEqual(refusal(home, {"devices": [{"name": "Lamp"}]}, ("rooms",)).status, 403)
        self.assertEqual(refusal(home, {"panels": [{"name": "Main panel", "breakers": [{"position": "9", "amps": 20}]}]}, ("devices", "rooms", "change", "delete")).status, 403)
        # Without the change permission, blanks can be filled in but values stay.
        apply(home, {"panels": [{"name": "Main panel", "breakers": [{"position": "5", "circuit": "Disposal", "wire": "12"}]}], "devices": [{"id": "77-2", "panel": "Main panel", "breaker": "1"}]}, ADD_ONLY)
        for document in ({"panels": [{"name": "Main panel", "breakers": [{"position": "1", "amps": 15}]}]}, {"panels": [{"name": "Main panel", "breakers": [{"position": "1", "circuit": "Den"}]}]},
                         {"panels": [{"name": "Main panel", "breakers": [{"position": "1a", "circuit": "Den"}]}]}, {"rooms": [{"name": "Kitchen", "width": 200}]},
                         {"rooms": [{"name": "Kitchen", "doors": []}]}, {"devices": [{"id": "77-1", "name": "Other"}]}, {"name": "Cabin"}):
            self.assertIn("only add", refusal(home, document, ADD_ONLY).problems[0]["message"], document)
        for document in ({"devices": ["77-1"]}, {"rooms": ["Kitchen"]}, {"circuits": [{"panel": "Main panel", "breaker": "1"}]}, {"floors": ["1st floor"]}, {"panels": ["Garage panel"]}):
            self.assertEqual(refusal(home, {"delete": document}, (*ADD_ONLY, "change")).status, 403)
        gone, _ = apply(home, {"delete": {"devices": ["77-1"], "rooms": ["Kitchen"], "circuits": [{"panel": "Main panel", "breaker": "2/4"}], "panels": ["Garage panel"]}})
        self.assertEqual(([r["name"] for r in gone["rooms"]], len(gone["panels"])), (["Living room"], 1))
        self.assertNotIn("Range", [c["name"] for c in gone["panels"][0]["circuits"]])
        kitchen = [p for p in gone["panels"][0]["points"] if p.get("room") == "Kitchen"]
        self.assertEqual((len(kitchen), any("spot" in p for p in kitchen)), (3, False))

    def test_wire_metal_sizes_and_dismissed_warnings(self):
        def wired(wire, amps=50):
            home, result = apply(empty_home(), {"panels": [{"name": "Main panel", "breakers": [{"position": "1", "amps": amps, "circuit": "Shed", "wire": wire}]}]})
            circuit = home["panels"][0]["circuits"][0]
            return circuit["gauge"], circuit.get("metal"), result["review"].get("problems", [])
        self.assertEqual(wired("6"), ("6", None, []))
        self.assertEqual(wired("#6 AWG copper"), ("6", None, []))
        for text in ("6 aluminum", "6 AL", "6-3 Aluminium"):
            gauge, metal, problems = wired(text)
            self.assertEqual((gauge, metal, len(problems)), ("6", "aluminum", 1), text)
            self.assertIn("6 AWG aluminum is usually rated for (40 A)", problems[0])
        self.assertEqual(wired("4/0 AL", 200)[:2], ("4/0", "aluminum"))
        self.assertEqual([wired(size)[0] for size in ("3", "1", "2/0", "250 kcmil", 1)], ["3", "1", "2/0", "250", "1"])
        for wrong in ("14 aluminum", "7", "wide", "300"):
            self.assertIn("wire size", refusal(empty_home(), {"panels": [{"name": "Main panel", "breakers": [{"position": "1", "circuit": "Shed", "wire": wrong}]}]}).problems[0]["message"], wrong)
        # What a person dismissed stays dismissed, only for that breaker and wire. An agent can't dismiss anything.
        home, _ = apply(empty_home(), {"panels": [{"name": "Main panel", "breakers": [{"position": "1", "amps": 60, "circuit": "Shed", "wire": "6"}]}]})
        hidden = {"amps": 60, "gauge": "6", "at": "2026-01-02T03:04:05.006Z", "by": "me"}
        home["panels"][0]["circuits"][0]["wireOk"] = hidden
        home, result = apply(home, {"name": "Cabin"})
        self.assertEqual(home["panels"][0]["circuits"][0]["wireOk"], hidden)
        self.assertNotIn("6 AWG", json.dumps(result["review"]))
        self.assertIn("6 AWG aluminum", json.dumps(apply(home, {"panels": [{"name": "Main panel", "breakers": [{"position": "1", "wire": "6 aluminum"}]}]})[1]["review"]))
        self.assertTrue(refusal(home, {"panels": [{"name": "Main panel", "breakers": [{"position": "1", "wireOk": hidden}]}]}).problems)

    def test_review_points_out_what_is_missing(self):
        home, result = apply(empty_home(), {"panels": [{"name": "Main panel", "breakers": [{"position": "1", "amps": 30, "circuit": "Den", "wire": 14}, {"position": "3", "amps": 20}]}],
                                            "rooms": [{"name": "Den", "width": 120, "depth": 120}], "devices": [{"room": "Hall", "name": "Lamp"}]})
        review = result["review"]
        self.assertIn("14 AWG", review["problems"][0])
        self.assertEqual(review["to_do"], {"breakers_without_a_circuit": ["breaker 3"], "circuits_without_devices": ["breaker 1, Den"], "devices_without_a_breaker": ["Hall: Lamp"],
                                           "devices_not_on_a_plan": ["Hall: Lamp"], "rooms_without_a_plan": ["Hall"], "rooms_not_on_a_floor": ["Den"]})

    def test_pictures_are_valid(self):
        home, _ = apply(empty_home(), EXAMPLE)
        book = Book(home)
        for image in (agent_api.draw(book, book.floors[0]), agent_api.draw(book, None, book.plan("living room"))):
            self.assertEqual(image[:8], b"\x89PNG\r\n\x1a\n")
            width, height = struct.unpack(">II", image[16:24])
            size = struct.unpack(">I", image[33:37])[0]
            self.assertEqual(len(zlib.decompress(image[41:41 + size])), height * (width * 3 + 1))
            self.assertLess(max(width, height), 1600)


class TokenTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.db = Path(self.temp.name) / "data" / "panelbook.sqlite3"
        initialize_database(self.db)
        self.server = PanelbookServer(("127.0.0.1", 0), self.db, local_mode=True)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = "http://127.0.0.1:%d" % self.server.server_address[1]
        # Password hashing is slow on purpose, so accounts are made with sessions only.
        from program.server import create_home
        with database(self.db) as db:
            for user, name in ((1, "owner"), (2, "friend")):
                db.execute("INSERT INTO users(id,username,password_hash,is_admin,is_super_admin) VALUES(?,?,'x',?,?)", (user, name, user == 1, user == 1))
                db.execute("INSERT INTO sessions(token_hash,csrf,user_id,expires_at) VALUES(?,?,?,?)", (hashlib.sha256(name.encode()).hexdigest(), name + "-csrf", user, int(time.time()) + 999))
            self.home = create_home(db, 1)["id"]
            self.other = create_home(db, 1, "Cabin")["id"]
            self.theirs = create_home(db, 2, "Friend's")["id"]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
        self.temp.cleanup()

    def request(self, path, method="GET", body=None, headers=None):
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(self.base + path, data=data, method=method, headers={"Content-Type": "application/json", **(headers or {})})
        try:
            with urllib.request.urlopen(request) as response:
                raw = response.read()
                return response.status, json.loads(raw) if "json" in response.headers["Content-Type"] else raw
        except urllib.error.HTTPError as error:
            return error.code, json.load(error)

    def as_user(self, path, method="GET", body=None, user="owner"):
        return self.request(path, method, body if method == "GET" else body or {}, {"Cookie": "panelbook_session=" + user, "Origin": self.base, "X-Panelbook-CSRF": user + "-csrf"})

    def token(self, can=ALL, home=None, days=7, user="owner"):
        status, result = self.as_user("/api/tokens", "POST", {"name": "Setup agent", "homeId": home, "can": list(can), "days": days}, user)
        self.assertEqual(status, 201, result)
        return result

    def agent(self, token, path, method="GET", body=None):
        return self.request("/api/v1" + path, method, body, {"Authorization": "Bearer " + token})

    def test_guide_is_open_and_everything_else_needs_a_token(self):
        status, guide = self.request("/api/v1")
        self.assertEqual((status, guide.decode()), (200, agent_api.GUIDE))
        cookie = {"Cookie": "panelbook_session=owner", "Origin": self.base, "X-Panelbook-CSRF": "owner-csrf"}
        for headers in ({}, cookie, {"Authorization": "Bearer pb_wrong"}, {"Authorization": "Basic abc"}, {"Authorization": "Bearer "}):
            for path, method in (("/api/v1/homes", "GET"), ("/api/v1/homes/%d" % self.home, "GET"), ("/api/v1/homes/%d/apply" % self.home, "POST")):
                status, result = self.request(path, method, {"name": "Mine"} if method == "POST" else None, headers)
                self.assertEqual(status, 401, (headers, path))
        # And a token opens nothing but the agent API.
        token = self.token()["token"]
        for path in ("/api/workspace", "/api/tokens", "/api/users", "/api/homes/%d/backups" % self.home):
            self.assertEqual(self.request(path, headers={"Authorization": "Bearer " + token})[0], 401)
        self.assertEqual(self.request("/api/homes/%d" % self.home, "PUT", {}, {"Authorization": "Bearer " + token, "Origin": self.base})[0], 401)

    def test_agent_sets_up_a_home_and_the_owner_can_undo_it(self):
        made = self.token(home=self.home)
        status, homes = self.agent(made["token"], "/homes")
        self.assertEqual([(h["id"], h["can"]) for h in homes["homes"]], [(self.home, ["read", *ALL])])
        status, dry = self.agent(made["token"], "/homes/%d/apply?dry_run=1" % self.home, "POST", EXAMPLE)
        self.assertEqual((status, dry["saved"], dry["revision"]), (200, False, 1))
        self.assertEqual(self.as_user("/api/homes/%d/backups" % self.home)[1]["backups"], [])
        status, result = self.agent(made["token"], "/homes/%d/apply" % self.home, "POST", EXAMPLE)
        self.assertEqual((status, result["saved"], result["revision"]), (200, True, 2))
        self.assertEqual(self.agent(made["token"], "/homes/%d/apply" % self.home, "POST", EXAMPLE)[1]["saved"], False)
        self.agent(made["token"], "/homes/%d/apply" % self.home, "POST", {"devices": [{"name": "Lamp"}]})
        status, home = self.agent(made["token"], "/homes/%d" % self.home)
        self.assertEqual((home["revision"], len(home["devices"]), len(home["rooms"])), (3, 7, 2))
        for query in ("floor=1st%20floor", "room=kitchen"):
            status, image = self.agent(made["token"], "/homes/%d/image?%s" % (self.home, query))
            self.assertEqual((status, image[:4]), (200, b"\x89PNG"))
        self.assertIn("1st floor", self.agent(made["token"], "/homes/%d/image?room=Attic" % self.home)[1]["error"])
        self.assertEqual(self.as_user("/api/revisions")[1]["homes"], {str(self.home): 3, str(self.other): 1})
        # Both runs of changes share one restore point.
        backups = self.as_user("/api/homes/%d/backups" % self.home)[1]["backups"]
        self.assertEqual([b["label"] for b in backups], ["Before changes by Setup agent"])
        self.assertEqual(self.as_user("/api/homes/%d/restore" % self.other, "POST", {"backupId": backups[0]["id"]})[0], 404)
        self.assertEqual(self.as_user("/api/homes/%d/restore" % self.home, "POST", {"backupId": backups[0]["id"]}, "friend")[0], 403)
        self.assertEqual(self.as_user("/api/homes/%d/restore" % self.home, "POST", {"backupId": backups[0]["id"]})[0], 200)
        home = self.agent(made["token"], "/homes/%d" % self.home)[1]
        self.assertEqual((home["revision"], home["rooms"], home["devices"]), (4, [], []))
        self.assertEqual(len(self.as_user("/api/homes/%d/backups" % self.home)[1]["backups"]), 2)

    def test_tokens_stay_within_their_home_role_and_time(self):
        one, everything, reader = self.token(home=self.home), self.token(), self.token(can=())
        self.assertEqual(self.agent(one["token"], "/homes/%d" % self.other)[0], 404)
        self.assertEqual(self.agent(one["token"], "/homes/%d/apply" % self.other, "POST", {"name": "X"})[0], 404)
        self.assertEqual(self.agent(everything["token"], "/homes/%d" % self.theirs)[0], 404)
        self.assertEqual(len(self.agent(everything["token"], "/homes")[1]["homes"]), 2)
        self.assertEqual(self.agent(reader["token"], "/homes/%d" % self.home)[0], 200)
        self.assertEqual(self.agent(reader["token"], "/homes/%d/apply" % self.home, "POST", {"devices": [{"name": "Lamp"}]})[0], 403)
        # Sharing a home as a viewer gives the friend's token no more than that.
        self.assertEqual(self.as_user("/api/homes/%d/members" % self.home, "POST", {"username": "friend", "role": "viewer"})[0], 201)
        friend = self.token(user="friend")
        self.assertEqual({h["id"]: h["can"] for h in self.agent(friend["token"], "/homes")[1]["homes"]}, {self.home: ["read"], self.theirs: ["read", *ALL]})
        self.assertEqual(self.agent(friend["token"], "/homes/%d/apply" % self.home, "POST", {"devices": [{"name": "Lamp"}]})[0], 403)
        self.as_user("/api/homes/%d/members/2" % self.home, "DELETE")
        self.assertEqual(self.agent(friend["token"], "/homes/%d" % self.home)[0], 404)
        with database(self.db) as db:
            db.execute("UPDATE api_tokens SET expires_at=? WHERE id=?", (int(time.time()) - 5, one["id"]))
        self.assertIn("expired", self.agent(one["token"], "/homes")[1]["error"])
        self.assertEqual(self.as_user("/api/tokens/%d" % everything["id"], "DELETE", user="friend")[0], 404)
        self.assertEqual(self.as_user("/api/tokens/%d" % everything["id"], "DELETE")[0], 200)
        self.assertEqual(self.agent(everything["token"], "/homes")[0], 401)

    def test_token_settings_are_checked_and_the_secret_is_never_kept(self):
        for body in ({"name": "", "can": []}, {"name": "A", "can": ["admin"]}, {"name": "A", "can": "panels"}, {"name": "A", "can": [], "days": 0}, {"name": "A", "can": [], "days": True}):
            self.assertEqual(self.as_user("/api/tokens", "POST", body)[0], 400, body)
        self.assertEqual(self.as_user("/api/tokens", "POST", {"name": "A", "can": [], "homeId": self.theirs})[0], 403)
        self.assertEqual(self.request("/api/tokens", "POST", {"name": "A", "can": []}, {"Cookie": "panelbook_session=owner", "Origin": self.base})[0], 403)
        made = self.token(can=("rooms", "panels"), home=self.other, days=None)
        listed = self.as_user("/api/tokens")[1]["tokens"]
        self.assertEqual([(t["name"], t["can"], t["homeName"], t["expiresAt"], t["lastUsedAt"], t["hint"]) for t in listed],
                         [("Setup agent", ["panels", "rooms"], "Cabin", None, None, made["token"][-4:])])
        self.assertNotIn(made["token"], json.dumps(listed))
        with database(self.db) as db:
            self.assertNotIn(made["token"], json.dumps([tuple(row) for row in db.execute("SELECT * FROM api_tokens")]))
        self.assertEqual(self.as_user("/api/tokens", user="friend")[1]["tokens"], [])

    def test_bad_requests_get_a_helpful_answer(self):
        token = self.token()["token"]
        apply_path = "/homes/%d/apply" % self.home
        status, result = self.agent(token, apply_path, "POST", {"rooms": [{"name": "Den", "width": 12, "depth": 14}]})
        self.assertEqual((status, result["problems"][0]["at"]), (400, "rooms[0]"))
        self.assertEqual(self.agent(token, "/homes/%d" % self.home)[1]["revision"], 1)
        self.assertEqual(self.agent(token, "/nothing")[0], 404)
        self.assertEqual(self.agent(token, apply_path)[0], 404)
        self.assertEqual(self.agent(token, "/homes/%d" % self.home, "PUT", {})[0], 404)
        self.assertEqual(self.agent(token, "/homes/x")[0], 404)
        request = urllib.request.Request(self.base + "/api/v1" + apply_path, data=b"{oops", method="POST", headers={"Content-Type": "application/json", "Authorization": "Bearer " + token})
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(request)
        self.assertEqual(json.load(caught.exception)["error"], "Invalid JSON.")

    def test_agents_writing_at_the_same_time_lose_nothing(self):
        token, failures = self.token()["token"], []

        def add(n):
            for i in range(5):
                status, result = self.agent(token, "/homes/%d/apply" % self.home, "POST", {"devices": [{"name": "Lamp %d-%d" % (n, i)}]})
                if status != 200:
                    failures.append(result)
        threads = [threading.Thread(target=add, args=(n,)) for n in range(4)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(failures, [])
        home = self.agent(token, "/homes/%d" % self.home)[1]
        self.assertEqual((len(home["devices"]), home["revision"]), (20, 21))


if __name__ == "__main__":
    unittest.main()
