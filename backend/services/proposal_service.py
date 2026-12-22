import json
import uuid

from backend.redis_client import redis_client
from backend.services.track_service import (
    get_track,
    publish_pending_track,
    publish_pending_youtube_track,
    delete_pending_track,
)


def proposals_key(code: str):
    return f"room:{code}:proposals"


async def create_proposal(
    code: str,
    track_id: str,
    sid: str,
    username: str,
    is_uploaded: bool = False,
):
    track = await get_track(track_id)

    if not track:
        return None

    if not is_uploaded and track.get("pending") == "true":
        return None

    proposal_id = str(uuid.uuid4())

    proposal = {
        "id": proposal_id,
        "track_id": track_id,
        "title": track.get("title", "Без названия"),
        "url": track.get("url", ""),
        "track_type": track.get("track_type", "mp3"),
        "youtube_id": track.get("youtube_id", ""),
        "username": username,
        "user_sid": sid,
        "status": "pending",
        "is_uploaded": bool(is_uploaded),
    }

    await redis_client.hset(
        proposals_key(code),
        proposal_id,
        json.dumps(proposal, ensure_ascii=False),
    )

    return proposal


async def get_proposals(code: str):
    raw_proposals = await redis_client.hgetall(
        proposals_key(code)
    )

    proposals = []

    for raw in raw_proposals.values():
        try:
            proposal = json.loads(raw)
            proposals.append(proposal)
        except (json.JSONDecodeError, TypeError):
            continue

    proposals.sort(
        key=lambda item: (
            item.get("status") != "pending",
            item.get("id", ""),
        )
    )

    return proposals


async def get_proposal(code: str, proposal_id: str):
    raw = await redis_client.hget(
        proposals_key(code),
        proposal_id,
    )

    if not raw:
        return None

    try:
        return json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return None


async def approve_proposal(code: str, proposal_id: str):
    proposal = await get_proposal(code, proposal_id)

    if not proposal or proposal.get("status") != "pending":
        return None

    track_id = proposal.get("track_id")

    if proposal.get("is_uploaded"):
        if proposal.get("track_type") == "youtube":
            track = await publish_pending_youtube_track(track_id)
        else:
            track = await publish_pending_track(track_id)
    else:
        track = await get_track(track_id)

    if not track:
        return None

    proposal["status"] = "approved"
    proposal["title"] = track.get("title", proposal["title"])
    proposal["url"] = track.get("url", "")
    proposal["track_type"] = track.get("track_type", "mp3")
    proposal["youtube_id"] = track.get("youtube_id", "")

    await redis_client.hset(
        proposals_key(code),
        proposal_id,
        json.dumps(proposal, ensure_ascii=False),
    )

    return proposal


async def reject_proposal(code: str, proposal_id: str):
    proposal = await get_proposal(code, proposal_id)

    if not proposal or proposal.get("status") != "pending":
        return None

    if proposal.get("is_uploaded"):
        await delete_pending_track(
            proposal.get("track_id")
        )

    proposal["status"] = "rejected"

    await redis_client.hset(
        proposals_key(code),
        proposal_id,
        json.dumps(proposal, ensure_ascii=False),
    )

    return proposal