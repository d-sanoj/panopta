import json
import struct

from app.services import designed_landmarks as source


def make_glb(materials, attributes=None):
    document = json.dumps({
        "materials": materials,
        "meshes": [{"primitives": [{"attributes": attributes or {}}]}],
    }).encode()
    document += b" " * (-len(document) % 4)
    return struct.pack("<4sIIII", b"glTF", 2, len(document) + 20, len(document), 0x4E4F534A) + document


def test_catalog_indexes_landmarks_and_reserves_the_animated_sphere():
    tiles, models = source.catalog()
    assert len(models) >= 3100
    assert set(source.LOCAL_MODELS) <= models.keys()
    assert all(row["id"] not in source.LOCAL_MODELS for rows in tiles.values() for row in rows)
    for landmark_id in ("agra-taj-mahal", "statue-of-liberty"):
        site = models[landmark_id]
        tile = source.tile_of(*site["anchor"])
        assert site in source.nearby(*tile, 0)
        assert site["lods"]["low"]["path"].startswith(f"/models/{landmark_id}/")
    x, y = source.tile_of(-86.1570453, 39.77073)
    assert any(row["id"] == "indy-birch-bayh-federal-building" for row in source.nearby(x, y, 0))


def test_light_model_preserves_authored_emission_and_adds_named_lights():
    neon = {"name": "neon-main", "emissiveFactor": [0.2, 0.4, 0.7]}
    body = make_glb([{"name": "window-bank"}, neon, {"name": "stone"}], {"_FLOODLIGHT": 1})
    output, mode = source.light_model(body)
    materials = json.loads(output[20:])["materials"]
    assert mode == "flood"
    assert materials[0]["emissiveFactor"] == [0.64, 0.34, 0.12]
    assert materials[1] == neon
    assert materials[2] == {"name": "stone"}
    assert struct.unpack_from("<I", output, 8)[0] == len(output)


def test_unlit_models_keep_their_bytes_and_get_the_uplight_shader():
    body = make_glb([{"name": "limestone"}])
    assert source.light_model(body) == (body, "uplight")
