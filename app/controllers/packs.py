from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from app.core.config import API_PREFIX
from app.services import packs

router = APIRouter(prefix=API_PREFIX, tags=["Scene data packs"])


@router.get("/packs", summary="List the scene data packs: bundled ones and your own")
async def list_packs():
    return {"packs": [packs.public(m) for m in packs.PACKS.values()], "rejected": packs.REJECTED,
            "limits": {"packs_per_scene": packs.MAX_PACKS, "asset_bytes": packs.MAX_ASSET_BYTES,
                       "geojson_features": 2000, "geojson_positions": 50000, "image_pixels": 4096}}


@router.get("/packs/{pack_id}", summary="One pack's manifest")
async def read_pack(pack_id: str):
    manifest = packs.PACKS.get(pack_id)
    if not manifest:
        raise HTTPException(404, "There is no scene pack with that id.")
    return packs.public(manifest)


@router.get("/packs/{pack_id}/{path:path}", summary="A file a pack's manifest names (nothing else)")
async def read_pack_asset(pack_id: str, path: str):
    found = packs.asset(pack_id, path)
    if not found:
        raise HTTPException(404, "That file is not part of the pack.")
    file, media_type = found
    return FileResponse(file, media_type=media_type, headers={"Cache-Control": "public, max-age=3600",
                                                               "X-Content-Type-Options": "nosniff"})
