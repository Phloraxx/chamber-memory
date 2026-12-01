"""Run only in a disposable copy of the installed gateway image."""

import asyncio
import json
import os
import socket
import tempfile

import httpx
import uvicorn
from cryptography.fernet import Fernet
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport
from mcp_gateway.app import create_app
from mcp_gateway.config import GatewayConfig


async def main():
    with tempfile.TemporaryDirectory() as tmp, socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen(16)
        origin = f"http://127.0.0.1:{sock.getsockname()[1]}"
        upstream = os.environ["CHAMBER_FIXTURE_URL"]
        config = GatewayConfig.model_validate({
            "server": {"public_url": origin},
            "auth": {
                "users": [{"username": "fixture", "password": "test-only"}],
                "encryption_key": Fernet.generate_key().decode(),
            },
            "storage": {"path": f"{tmp}/gateway.db"},
            "backends": {"chamber": {
                "url": upstream,
                "auth": {"type": "bearer", "token": os.environ["CHAMBER_FIXTURE_TOKEN"]},
            }},
        })
        app = create_app(config)
        access = app.state.oauth_provider._issue_tokens(
            client_id="temporary-fixture-client",
            scopes=["mcp"],
            subject="fixture",
            resource=None,
        ).access_token
        server = uvicorn.Server(uvicorn.Config(app, log_level="error"))
        task = asyncio.create_task(server.serve(sockets=[sock]))
        try:
            async with asyncio.timeout(5):
                while not server.started:
                    await asyncio.sleep(0.02)
            async with httpx.AsyncClient() as http:
                unauthorized = await http.post(f"{origin}/mcp", json={})
                assert unauthorized.status_code == 401, unauthorized.status_code
                not_forwarded = await http.post(
                    upstream, json={}, headers={"Authorization": f"Bearer {access}"}
                )
                assert not_forwarded.status_code == 401
            async with Client(StreamableHttpTransport(f"{origin}/mcp", auth=access)) as client:
                names = {tool.name for tool in await client.list_tools()}
                assert names == {
                    "gateway_status",
                    "chamber_memory_search", "chamber_memory_history", "chamber_memory_status",
                }, names
                result = await client.call_tool("chamber_memory_search", {"text": "violin teacher"})
                payload = json.loads(result.content[0].text)
                assert payload["matches"][0]["evidence"][0]["message"] == "message-one"
                denied = await client.call_tool(
                    "chamber_memory_search", {"text": "violin teacher", "project": "forbidden"},
                    raise_on_error=False,
                )
                assert denied.is_error
            print("Installed MCP gateway: authenticated discovery and evidence recall passed; upstream credential and project scope enforced.")
        finally:
            server.should_exit = True
            await task


asyncio.run(main())
