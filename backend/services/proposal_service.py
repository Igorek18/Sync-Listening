
import json
import uuid
from datetime import datetime, timezone

from backend.redis_client import redis_client
from backend.services.track_service import get_track


def get_proposals_key(code: str):
    return f"room:{code.upper()}:proposals"


async def create_proposal(code: str, track_id: str, user_id: str, username: str):
    room_key = f"room:{code.upper()}"

    if not await redis_client.exists(room_key):
        return None

    track = await get_track(track_id)

    if not track:
        return None

    proposal_id = str(uuid.uuid4())

    proposal = {
        "id": proposal_id,
        "track_id": track_id,
        "title": track.get("title", "Неизвестный трек"),
        "url": track.get("url", ""),
        "user_id": user_id,
        "username": username,
        "status": "pending",
        "created_at": datetime.now(timezone.utc).isoformat()
    }

    await redis_client.hset(
        get_proposals_key(code),
        proposal_id,
        json.dumps(proposal, ensure_ascii=False)
    )

    return proposal


async def get_proposals(code: str):
    raw_proposals = await redis_client.hgetall(get_proposals_key(code))

    proposals = []

    for raw in raw_proposals.values():
        try:
            proposals.append(json.loads(raw))
        except (json.JSONDecodeError, TypeError):
            continue

    proposals.sort(key=lambda item: item.get("created_at", ""))

    return proposals


async def approve_proposal(code: str, proposal_id: str):
    key = get_proposals_key(code)

    raw = await redis_client.hget(key, proposal_id)

    if not raw:
        return None

    proposal = json.loads(raw)

    if proposal.get("status") != "pending":
        return None

    track = await get_track(proposal["track_id"])

    if not track:
        return None

    proposal["status"] = "approved"

    await redis_client.hset(
        key,
        proposal_id,
        json.dumps(proposal, ensure_ascii=False)
    )

    return proposal


async def reject_proposal(code: str, proposal_id: str):
    key = get_proposals_key(code)

    raw = await redis_client.hget(key, proposal_id)

    if not raw:
        return None

    proposal = json.loads(raw)

    if proposal.get("status") != "pending":
        return None

    proposal["status"] = "rejected"

    await redis_client.hset(
        key,
        proposal_id,
        json.dumps(proposal, ensure_ascii=False)
    )

    return proposal
