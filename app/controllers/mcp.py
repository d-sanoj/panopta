"""Panopta's MCP tools at /mcp of the web app itself, and the add-on that gives them to the Claude app.

Someone who has the map open then has the MCP server too: there is no second program to start and no path to a folder to
get right. Only this computer may use it, and no web page but Panopta's own."""

from contextlib import asynccontextmanager

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from mcp.server.transport_security import TransportSecuritySettings

from app import mcp_server
from app.controllers.capabilities import same_computer
from app.core.config import API_PREFIX
from app.services import addon

router = APIRouter(prefix=API_PREFIX, tags=["MCP"])


class Tools:
    """The MCP server as one route. It is made when the app starts, because it lives in the app's event loop."""

    def __init__(self):
        self.app = None

    async def __call__(self, scope, receive, send):
        request = Request(scope)
        try:
            same_computer(request)
            base = f"{request.url.scheme}://{request.url.netloc}"
            if request.headers.get("origin") not in (None, base):
                raise HTTPException(403, "Web pages cannot use Panopta's MCP server.")
            if not self.app:
                raise HTTPException(503, "Panopta is still starting. Try again in a moment.")
        except HTTPException as error:
            await JSONResponse({"detail": error.detail}, status_code=error.status_code)(scope, receive, send)
            return
        held = mcp_server.SERVED.set((base, request.headers.get("x-annotations-token", "")))
        try:
            await self.app(scope, receive, send)
        finally:
            mcp_server.SERVED.reset(held)


tools = Tools()


@asynccontextmanager
async def serving():
    names = ["127.0.0.1", "localhost", "[::1]"]
    app = mcp_server.server.streamable_http_app(
        json_response=True, stateless_http=True, max_request_body_size=1_000_000, host="127.0.0.1",
        transport_security=TransportSecuritySettings(allowed_hosts=[*names, *(f"{name}:*" for name in names)],
                                                     allowed_origins=[f"http://{name}:*" for name in names]))
    async with app.router.lifespan_context(app):
        tools.app = app
        try:
            yield
        finally:
            tools.app = None


@router.get("/connect/panopta.mcpb", summary="The add-on that gives the Claude app Panopta's tools, installed with a double click")
async def claude_addon(request: Request) -> Response:
    same_computer(request)
    listed = [one.model_dump(mode="json", by_alias=True, exclude_none=True) for one in await mcp_server.server.list_tools()]
    made = addon.build(f"http://127.0.0.1:{request.url.port or 80}", listed, mcp_server.server.instructions or "")
    return Response(made, media_type="application/octet-stream", headers={"Content-Disposition": 'attachment; filename="panopta.mcpb"', "Cache-Control": "no-store"})
