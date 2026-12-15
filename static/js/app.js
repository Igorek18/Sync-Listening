
const socket = io();

const audioPlayer = document.getElementById("audioPlayer");
const chatMessages = document.getElementById("chatMessages");
const chatInput = document.getElementById("chatInput");
const sendChatButton = document.getElementById("sendChatButton");
const progressBar = document.getElementById("progressBar");

let currentRoom = null;
let currentUsername = null;
let currentIsOwner = false;
let currentTrackId = null;

let ownerToken = null;
let ownerTokenRoom = null;

let roomMembers = [];
let votingState = { active: false, total_votes: 0, candidates: [] };
let proposals = [];
let playbackQueue = [];

let applyingRemoteState = false;
let applyingRemoteTimer = null;

// Защита от устаревших асинхронных команд воспроизведения.
let playbackGeneration = 0;

// ID удалённых композиций, которые больше нельзя запускать.
const removedTrackIds = new Set();

// ==========================================
// УТИЛИТЫ
// ==========================================

function setMessage(id, text, type = "") {
    const element = document.getElementById(id);
    if (!element) return;

    element.textContent = text;
    element.className = "message " + type;
}

function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00";

    return Math.floor(seconds / 60) + ":" +
        String(Math.floor(seconds % 60)).padStart(2, "0");
}

function updateConnection(connected) {
    const status = document.getElementById("connectionStatus");
    const dot = document.getElementById("connectionDot");

    if (status) {
        status.textContent = connected
            ? "Подключено к серверу"
            : "Нет соединения";
    }

    if (dot) dot.classList.toggle("online", connected);
}

function updateRoomInterface() {
    document.getElementById("roomSetup").classList.toggle(
        "hidden", Boolean(currentRoom)
    );

    document.getElementById("roomConnected").classList.toggle(
        "hidden", !currentRoom
    );

    document.getElementById("headerRoomCode").textContent =
        currentRoom || "НЕ ПОДКЛЮЧЕНА";

    document.getElementById("roomStatus").textContent =
        currentRoom ? "В комнате" : "Не подключён";

    document.getElementById("roomStatus").classList.toggle(
        "online", Boolean(currentRoom)
    );

    chatInput.disabled = !currentRoom;
    sendChatButton.disabled = !currentRoom;

    document.getElementById("playerRole").textContent =
        currentIsOwner
            ? "Создатель комнаты"
            : currentRoom
                ? "Участник комнаты"
                : "Локальное воспроизведение";

    document.getElementById("playPauseButton").classList.toggle(
        "hidden", !currentIsOwner || !currentRoom
    );

    progressBar.disabled = !(currentIsOwner && currentRoom);

    document.getElementById("votingOwnerControls").classList.toggle(
        "hidden", !currentIsOwner
    );

    renderUsers();
    renderVoting();
    renderQueue();
    loadTracks();
}

// ==========================================
// СОЗДАНИЕ И ВХОД В КОМНАТУ
// ==========================================

async function createRoom() {
    const username = document.getElementById("username").value.trim();

    if (!username) {
        setMessage("roomMessage", "Сначала введи своё имя", "error");
        return;
    }

    if (!socket.connected) {
        setMessage("roomMessage", "Нет подключения к серверу", "error");
        return;
    }

    try {
        const response = await fetch("/api/rooms", { method: "POST" });
        const result = await response.json();

        if (!response.ok) {
            throw new Error(result.detail || "Не удалось создать комнату");
        }

        ownerToken = result.owner_token;
        ownerTokenRoom = result.code;

        document.getElementById("roomCodeInput").value = result.code;

        joinRoom();

    } catch (error) {
        setMessage("roomMessage", error.message, "error");
    }
}

function joinRoom() {
    const username = document.getElementById("username").value.trim();

    const code = document.getElementById("roomCodeInput")
        .value.trim().toUpperCase();

    if (!username) {
        setMessage("roomMessage", "Введи своё имя", "error");
        return;
    }

    if (!code) {
        setMessage("roomMessage", "Введи код комнаты", "error");
        return;
    }

    if (!socket.connected) {
        setMessage("roomMessage", "Нет подключения к серверу", "error");
        return;
    }

    currentUsername = username;

    socket.emit("join_room", {
        code,
        username,
        owner_token: ownerTokenRoom === code ? ownerToken : ""
    });
}

socket.on("room_joined", data => {
    currentRoom = data.code;
    currentIsOwner = data.is_owner === true;

    document.getElementById("roomTitle").textContent = data.code;

    document.getElementById("roomRole").textContent = currentIsOwner
        ? "Ты создатель комнаты. Можешь управлять плеером, голосованием и участниками."
        : "Ты участник комнаты. Можешь общаться, предлагать музыку и голосовать.";

    setMessage(
        "roomMessage",
        currentIsOwner
            ? "Комната создана. Ты её владелец."
            : "Ты подключился к комнате.",
        "success"
    );

    updateRoomInterface();
    clearChat();

    if (data.state && data.state.track_url) {
        applyPlayback(data.state);
    }

    socket.emit("voting_get_state");
    socket.emit("proposal_get");
    socket.emit("queue_get");
});

function leaveRoom() {
    if (!currentRoom) return;

    socket.emit("leave_room");
    resetRoomState();

    setMessage("roomMessage", "Ты покинул комнату", "success");
}

function resetRoomState() {
    playbackGeneration++;

    currentRoom = null;
    currentIsOwner = false;
    currentTrackId = null;

    ownerToken = null;
    ownerTokenRoom = null;

    roomMembers = [];
    proposals = [];
    playbackQueue = [];

    votingState = {
        active: false,
        total_votes: 0,
        candidates: []
    };

    chatInput.value = "";
    chatInput.disabled = true;
    sendChatButton.disabled = true;

    clearChat();

    applyingRemoteState = true;
    clearTimeout(applyingRemoteTimer);

    audioPlayer.pause();
    audioPlayer.removeAttribute("src");
    audioPlayer.load();

    document.getElementById("currentTrack").textContent =
        "Композиция не выбрана";

    document.getElementById("currentTime").textContent = "0:00";
    document.getElementById("duration").textContent = "0:00";
    progressBar.value = 0;

    document.getElementById("playbackStatus").textContent = "Ожидание";

    document.getElementById("proposalList").innerHTML =
        '<div class="empty">Пока предложений нет</div>';

    applyingRemoteTimer = setTimeout(() => {
        applyingRemoteState = false;
    }, 500);

    renderQueue();
    updateRoomInterface();
}

socket.on("room_error", data => {
    setMessage("roomMessage", data?.message || "Ошибка комнаты", "error");
});

socket.on("kicked", data => {
    resetRoomState();

    setMessage(
        "roomMessage",
        data?.message || "Тебя исключили из комнаты",
        "error"
    );
});

socket.on("connect", () => updateConnection(true));
socket.on("disconnect", () => updateConnection(false));

// ==========================================
// УЧАСТНИКИ
// ==========================================

socket.on("room_users", users => {
    if (!Array.isArray(users)) return;

    if (!roomMembers.length) {
        roomMembers = users.map(username => ({ username }));
        renderUsers();
    }
});

socket.on("room_users_detailed", users => {
    if (!Array.isArray(users)) return;

    roomMembers = users;
    renderUsers();
});

function renderUsers() {
    const container = document.getElementById("roomUsers");

    container.replaceChildren();

    document.getElementById("userCount").textContent =
        roomMembers.length;

    if (!currentRoom || roomMembers.length === 0) {
        container.innerHTML =
            '<div class="empty">Участников пока нет</div>';
        return;
    }

    roomMembers.forEach(member => {
        const row = document.createElement("div");
        row.className = "user-item";

        const name = document.createElement("span");
        name.className = "user-name";
        name.textContent = member.username || "Участник";

        row.appendChild(name);

        if (member.sid && member.sid === socket.id && currentIsOwner) {
            const owner = document.createElement("span");
            owner.className = "owner-label";
            owner.textContent = "ТЫ · СОЗДАТЕЛЬ";
            row.appendChild(owner);

        } else if (currentIsOwner && member.sid) {
            const kick = document.createElement("button");

            kick.className = "danger small";
            kick.textContent = "Исключить";
            kick.onclick = () => kickMember(member.sid);

            row.appendChild(kick);
        }

        container.appendChild(row);
    });
}

function kickMember(targetSid) {
    if (!currentIsOwner || !targetSid) return;

    showConfirmModal(
        "Исключить участника?",
        "Участник будет удалён из комнаты и потеряет доступ к общему прослушиванию.",
        () => {
            socket.emit("kick_member", {
                target_sid: targetSid
            });
        },
        "Исключить"
    );
}

// ==========================================
// ОКНО ПОДТВЕРЖДЕНИЯ
// ==========================================

function showConfirmModal(
    title,
    description,
    onConfirm,
    confirmText = "Подтвердить"
) {
    document.getElementById("customConfirmModal")?.remove();

    const modal = document.createElement("div");
    modal.id = "customConfirmModal";

    modal.innerHTML = `
        <div class="confirm-overlay">
            <div class="confirm-window">
                <div class="confirm-icon">!</div>
                <h3>${title}</h3>
                <p>${description}</p>

                <div class="confirm-actions">
                    <button class="secondary" id="confirmCancel">
                        Отмена
                    </button>

                    <button class="danger" id="confirmAccept">
                        ${confirmText}
                    </button>
                </div>
            </div>
        </div>
    `;

    document.body.appendChild(modal);

    const closeModal = () => {
        modal.classList.add("closing");
        setTimeout(() => modal.remove(), 180);
        document.removeEventListener("keydown", escapeHandler);
    };

    modal.querySelector("#confirmCancel").onclick = closeModal;

    modal.querySelector("#confirmAccept").onclick = () => {
        closeModal();
        onConfirm();
    };

    modal.querySelector(".confirm-overlay").onclick = event => {
        if (event.target.classList.contains("confirm-overlay")) {
            closeModal();
        }
    };

    const escapeHandler = event => {
        if (event.key === "Escape") closeModal();
    };

    document.addEventListener("keydown", escapeHandler);
}

// ==========================================
// КОД КОМНАТЫ
// ==========================================

async function copyRoomCode() {
    if (!currentRoom) {
        setMessage("roomMessage", "Нет активной комнаты", "error");
        return;
    }

    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(currentRoom);
        } else {
            const textarea = document.createElement("textarea");

            textarea.value = currentRoom;
            textarea.setAttribute("readonly", "");

            textarea.style.position = "fixed";
            textarea.style.left = "-9999px";
            textarea.style.top = "0";

            document.body.appendChild(textarea);

            textarea.select();
            textarea.setSelectionRange(0, textarea.value.length);

            const copied = document.execCommand("copy");
            textarea.remove();

            if (!copied) {
                throw new Error("Не удалось скопировать код");
            }
        }

        setMessage(
            "roomMessage",
            "✓ Код комнаты скопирован!",
            "success"
        );

    } catch (error) {
        console.error("Ошибка копирования:", error);

        setMessage(
            "roomMessage",
            "Не удалось скопировать код",
            "error"
        );
    }
}

// ==========================================
// ЧАТ
// ==========================================

function clearChat() {
    chatMessages.replaceChildren();
}

function formatChatTime(timestamp) {
    const date = new Date(timestamp);

    if (Number.isNaN(date.getTime())) return "";

    return date.toLocaleTimeString("ru-RU", {
        hour: "2-digit",
        minute: "2-digit"
    });
}

function renderChatMessage(message) {
    const item = document.createElement("div");

    if (message.type === "system") {
        item.className = "chat-message system";
        item.textContent = message.text;

    } else {
        item.className = "chat-message";

        if (message.username === currentUsername) {
            item.classList.add("own");
        }

        const header = document.createElement("div");
        header.className = "chat-message-header";

        const username = document.createElement("span");
        username.className = "chat-username";
        username.textContent = message.username || "Участник";

        const time = document.createElement("span");
        time.className = "chat-time";
        time.textContent = formatChatTime(message.timestamp);

        const text = document.createElement("div");
        text.className = "chat-text";
        text.textContent = message.text;

        header.append(username, time);
        item.append(header, text);
    }

    chatMessages.appendChild(item);
    chatMessages.scrollTop = chatMessages.scrollHeight;
}

function renderChatHistory(messages) {
    clearChat();

    if (!Array.isArray(messages) || messages.length === 0) {
        chatMessages.innerHTML =
            '<div class="empty">Пока сообщений нет. Начни общение!</div>';
        return;
    }

    messages.forEach(renderChatMessage);
}

socket.on("chat_history", renderChatHistory);

socket.on("new_message", message => {
    if (currentRoom) renderChatMessage(message);
});

socket.on("chat_error", data => {
    setMessage("chatMessageStatus", data?.message || "Ошибка отправки", "error");
});

function sendChatMessage() {
    if (!currentRoom) return;

    const text = chatInput.value.trim();

    if (!text) return;

    if (text.length > 500) {
        setMessage("chatMessageStatus", "Сообщение слишком длинное", "error");
        return;
    }

    socket.emit("send_message", { text });
    chatInput.value = "";

    setMessage("chatMessageStatus", "");
}

chatInput.addEventListener("keydown", event => {
    if (event.key === "Enter") sendChatMessage();
});

// ==========================================
// МУЗЫКАЛЬНАЯ БИБЛИОТЕКА
// ==========================================

async function loadTracks() {
    const container = document.getElementById("trackList");

    if (!container) return;

    try {
        const response = await fetch("/api/tracks");

        if (!response.ok) {
            throw new Error("Не удалось загрузить библиотеку");
        }

        const tracks = await response.json();
        renderTracks(tracks);

    } catch (error) {
        container.textContent = error.message;
    }
}

function renderTracks(tracks) {
    const container = document.getElementById("trackList");

    if (!container) return;

    container.replaceChildren();

    if (!tracks || tracks.length === 0) {
        container.innerHTML =
            '<div class="empty">Библиотека пока пуста</div>';
        return;
    }

    tracks.forEach(track => {
        const card = document.createElement("div");
        card.className = "track-card";

        const title = document.createElement("div");
        title.className = "track-title";
        title.textContent = track.title || "Без названия";

        const actions = document.createElement("div");
        actions.className = "track-actions";

        const listen = document.createElement("button");
        listen.textContent = "▶ Слушать";
        listen.className = "small";
        listen.onclick = () => playTrack(track);

        actions.appendChild(listen);

        if (currentRoom) {
            const propose = document.createElement("button");
            propose.textContent = "＋ Предложить";
            propose.className = "secondary small";
            propose.onclick = () => proposeTrack(track.id);

            actions.appendChild(propose);

            const addQueue = document.createElement("button");
            addQueue.textContent = "＋ В очередь";
            addQueue.className = "secondary small";
            addQueue.onclick = () => addTrackToQueue(track.id);

            actions.appendChild(addQueue);
        }

        if (currentRoom && currentIsOwner) {
            const remove = document.createElement("button");

            remove.textContent = "✕ Удалить";
            remove.className = "danger small";

            remove.onclick = () => {
                showConfirmModal(
                    "Удалить композицию?",
                    "Композиция будет удалена из общей музыкальной библиотеки и исчезнет у всех пользователей. Это действие нельзя отменить.",
                    () => {
                        socket.emit("track_delete", {
                            track_id: track.id
                        });

                        setMessage(
                            "libraryMessage",
                            "Отправляем запрос на удаление..."
                        );
                    },
                    "Удалить"
                );
            };

            actions.appendChild(remove);
        }

        card.append(title, actions);
        container.appendChild(card);
    });
}

function proposeTrack(trackId) {
    if (!currentRoom) {
        setMessage("libraryMessage", "Сначала войди в комнату", "error");
        return;
    }

    socket.emit("proposal_create", { track_id: trackId });

    setMessage("libraryMessage", "Отправляем предложение...");
}

socket.on("tracks_updated", tracks => {
    renderTracks(tracks);

    if (Array.isArray(tracks) && currentTrackId) {
        const trackStillExists = tracks.some(
            track => String(track.id) === String(currentTrackId)
        );

        if (!trackStillExists) {
            stopRemovedTrack(currentTrackId);
        }
    }
});

socket.on("track_delete_result", data => {
    if (data?.success) {
        setMessage(
            "libraryMessage",
            data.message || "Композиция удалена",
            "success"
        );
    } else {
        setMessage(
            "libraryMessage",
            data?.message || "Не удалось удалить композицию",
            "error"
        );
    }
});

// ==========================================
// УДАЛЕНИЕ ТЕКУЩЕГО ТРЕКА
// ==========================================

function stopRemovedTrack(trackId) {
    if (trackId === undefined || trackId === null) return;

    const removedId = String(trackId);

    // Останавливаем только ту композицию, которая была удалена.
    if (
        currentTrackId !== null &&
        String(currentTrackId) !== removedId
    ) {
        return;
    }

    // Запоминаем удалённый ID, чтобы старое событие
    // playback_changed не смогло запустить его снова.
    removedTrackIds.add(removedId);

    // Отменяем все ожидающие асинхронные операции play().
    playbackGeneration++;

    applyingRemoteState = true;
    clearTimeout(applyingRemoteTimer);

    audioPlayer.pause();
    audioPlayer.removeAttribute("src");
    audioPlayer.load();

    currentTrackId = null;

    document.getElementById("currentTrack").textContent =
        "Композиция не выбрана";

    const hint = document.getElementById("playerHint");
    if (hint) hint.textContent = "Ожидание музыки";

    document.getElementById("currentTime").textContent = "0:00";
    document.getElementById("duration").textContent = "0:00";

    progressBar.value = 0;
    progressBar.max = 100;

    updatePlayButton();

    document.getElementById("playbackStatus").textContent =
        "Остановлено";

    applyingRemoteTimer = setTimeout(() => {
        applyingRemoteState = false;
    }, 500);

    console.log("[PLAYER] Удалённая композиция остановлена:", removedId);
}

socket.on("track_removed", data => {
    if (!data || data.track_id === undefined) return;

    console.log("[SOCKET] Получено событие track_removed:", data);

    stopRemovedTrack(data.track_id);
});

// ==========================================
// ОШИБКИ И ЗАГРУЗКА ПРЕДЛОЖЕНИЙ
// ==========================================

socket.on("proposal_error", data => {
    setMessage(
        "proposalMessage",
        data?.message || "Ошибка предложения",
        "error"
    );
});

socket.on("track_upload_result", data => {
    if (data?.success) {
        setMessage("proposalMessage", data.message, "success");

        const fileInput = document.getElementById("proposalFile");

        if (fileInput) fileInput.value = "";

        loadTracks();
    } else {
        setMessage(
            "proposalMessage",
            data?.message || "Не удалось загрузить композицию",
            "error"
        );
    }
});

// ==========================================
// ОЧЕРЕДЬ ВОСПРОИЗВЕДЕНИЯ
// ==========================================

function addTrackToQueue(trackId) {
    if (!currentRoom) {
        setMessage("libraryMessage", "Сначала войди в комнату", "error");
        return;
    }

    socket.emit("queue_add", { track_id: trackId });
    setMessage("libraryMessage", "Добавляем композицию в очередь...");
}

socket.on("queue_update", data => {
    playbackQueue = Array.isArray(data) ? data : [];
    renderQueue();
});

socket.on("queue_error", data => {
    setMessage("queueMessage", data?.message || "Ошибка очереди", "error");
});

function renderQueue() {
    const container = document.getElementById("queueList");

    if (!container) return;

    container.replaceChildren();

    const count = document.getElementById("queueCount");
    if (count) count.textContent = playbackQueue.length;

    if (!currentRoom || playbackQueue.length === 0) {
        container.innerHTML =
            '<div class="empty queue-empty">Очередь пока пуста</div>';
        return;
    }

    playbackQueue.forEach((track, index) => {
        const item = document.createElement("div");
        item.className = "queue-item";

        const position = document.createElement("span");
        position.className = "queue-position";
        position.textContent = index + 1;

        const info = document.createElement("div");
        info.className = "queue-info";

        const title = document.createElement("div");
        title.className = "track-title";
        title.textContent = track.title || "Без названия";

        const meta = document.createElement("div");
        meta.className = "queue-meta";
        meta.textContent = index === 0
            ? "Следующая композиция"
            : "В очереди";

        info.append(title, meta);
        item.append(position, info);

        if (currentIsOwner) {
            const actions = document.createElement("div");
            actions.className = "track-actions";

            const up = document.createElement("button");
            up.className = "secondary small";
            up.textContent = "↑";
            up.title = "Переместить выше";
            up.disabled = index === 0;
            up.onclick = () => moveQueueTrack(track.id, index - 1);

            const down = document.createElement("button");
            down.className = "secondary small";
            down.textContent = "↓";
            down.title = "Переместить ниже";
            down.disabled = index === playbackQueue.length - 1;
            down.onclick = () => moveQueueTrack(track.id, index + 1);

            const remove = document.createElement("button");
            remove.className = "danger small";
            remove.textContent = "✕";
            remove.title = "Удалить из очереди";
            remove.onclick = () => removeQueueTrack(track.id);

            actions.append(up, down, remove);
            item.appendChild(actions);
        }

        container.appendChild(item);
    });
}

function moveQueueTrack(trackId, position) {
    if (!currentIsOwner || !currentRoom) return;

    socket.emit("queue_move", { track_id: trackId, position });
}

function removeQueueTrack(trackId) {
    if (!currentIsOwner || !currentRoom) return;

    socket.emit("queue_remove", { track_id: trackId });
}

function playNextFromQueue() {
    if (!currentIsOwner || !currentRoom) return;

    socket.emit("queue_play_next");
}

// ==========================================
// ЗАГРУЗКА MP3 В КОМНАТУ
// ==========================================

async function uploadProposal() {
    if (!currentRoom) {
        setMessage("proposalMessage", "Сначала войди в комнату", "error");
        return;
    }

    const input = document.getElementById("proposalFile");
    const file = input.files[0];

    if (!file) {
        setMessage("proposalMessage", "Выбери MP3-файл", "error");
        return;
    }

    if (!file.name.toLowerCase().endsWith(".mp3")) {
        setMessage("proposalMessage", "Можно загружать только MP3", "error");
        return;
    }

    if (file.size > 30 * 1024 * 1024) {
        setMessage("proposalMessage", "Максимальный размер — 30 МБ", "error");
        return;
    }

    try {
        setMessage("proposalMessage", "Загружаем файл...");

        const buffer = await file.arrayBuffer();

        socket.emit("track_upload_proposal", {
            filename: file.name,
            content: new Uint8Array(buffer)
        });

    } catch {
        setMessage("proposalMessage", "Ошибка чтения файла", "error");
    }
}

// ==========================================
// ПРЕДЛОЖЕНИЯ
// ==========================================

socket.on("proposals_update", data => {
    proposals = Array.isArray(data) ? data : [];
    renderProposals();
});

function renderProposals() {
    const container = document.getElementById("proposalList");

    container.replaceChildren();

    document.getElementById("proposalCount").textContent =
        proposals.length;

    if (!proposals.length) {
        container.innerHTML =
            '<div class="empty">Пока предложений нет</div>';
        return;
    }

    proposals.forEach(proposal => {
        const card = document.createElement("div");
        card.className = "proposal-card";

        const top = document.createElement("div");
        top.className = "track-top";

        const title = document.createElement("div");
        title.className = "track-title";
        title.textContent = proposal.title;

        const status = document.createElement("span");
        status.className = "status " + proposal.status;

        status.textContent =
            proposal.status === "pending" ? "Ожидает" :
            proposal.status === "approved" ? "Одобрено" :
            "Отклонено";

        top.append(title, status);

        const meta = document.createElement("div");
        meta.className = "proposal-meta";
        meta.textContent =
            "Предложил: " + (proposal.username || "Участник");

        card.append(top, meta);

        if (currentIsOwner && proposal.status === "pending") {
            const actions = document.createElement("div");
            actions.className = "track-actions";

            const approve = document.createElement("button");
            approve.className = "success small";
            approve.textContent = "Одобрить";
            approve.onclick = () => {
                socket.emit("proposal_approve", {
                    proposal_id: proposal.id
                });
            };

            const reject = document.createElement("button");
            reject.className = "danger small";
            reject.textContent = "Отклонить";
            reject.onclick = () => {
                socket.emit("proposal_reject", {
                    proposal_id: proposal.id
                });
            };

            actions.append(approve, reject);
            card.appendChild(actions);
        }

        container.appendChild(card);
    });
}

// ==========================================
// ГОЛОСОВАНИЕ
// ==========================================

socket.on("voting_update", data => {
    votingState = data || {
        active: false,
        total_votes: 0,
        candidates: []
    };

    renderVoting();
});

socket.on("voting_error", data => {
    setMessage("votingMessage", data?.message || "Ошибка голосования", "error");
});

function renderVoting() {
    const container = document.getElementById("candidateList");

    if (!container) return;

    container.replaceChildren();

    const candidates = votingState.candidates || [];
    const totalVotes = votingState.total_votes || 0;
    const active = votingState.active === true;

    const status = document.getElementById("votingStatus");

    status.textContent = active ? "Идёт голосование" : "Завершено";
    status.classList.toggle("online", active);

    document.getElementById("votingInfo").textContent =
        "Всего голосов: " + totalVotes +
        (
            active
                ? " · Ты можешь изменить свой голос до завершения."
                : " · Ожидается запуск голосования создателем."
        );

    document.getElementById("startVotingButton").disabled =
        active || candidates.length === 0;

    document.getElementById("closeVotingButton").disabled = !active;

    if (!candidates.length) {
        container.innerHTML =
            '<div class="empty">Пока нет композиций для голосования</div>';
        return;
    }

    const maxVotes = Math.max(
        1,
        ...candidates.map(candidate => candidate.votes || 0)
    );

    candidates.forEach(candidate => {
        const card = document.createElement("div");
        card.className = "candidate-card";

        const top = document.createElement("div");
        top.className = "track-top";

        const title = document.createElement("div");
        title.className = "track-title";
        title.textContent = candidate.title;

        const votes = document.createElement("span");
        votes.className = "vote-count";
        votes.textContent = (candidate.votes || 0) + " голос.";

        top.append(title, votes);

        const bar = document.createElement("div");
        bar.className = "vote-bar";

        const fill = document.createElement("div");
        fill.className = "vote-bar-fill";

        fill.style.width =
            ((candidate.votes || 0) / maxVotes * 100) + "%";

        bar.appendChild(fill);

        const actions = document.createElement("div");
        actions.className = "track-actions";

        if (active && currentRoom) {
            const vote = document.createElement("button");
            vote.className = "small";
            vote.textContent = "Голосовать";
            vote.onclick = () => {
                socket.emit("voting_vote", {
                    track_id: candidate.track_id
                });
            };

            actions.appendChild(vote);
        }

        if (currentIsOwner) {
            const play = document.createElement("button");
            play.className = "success small";
            play.textContent = "▶ Включить";

            play.onclick = () => playTrack({
                id: candidate.track_id,
                title: candidate.title,
                url: candidate.url
            });

            actions.appendChild(play);

            const remove = document.createElement("button");
            remove.className = "danger small";
            remove.textContent = "Убрать";

            remove.onclick = () => {
                socket.emit("voting_remove_candidate", {
                    track_id: candidate.track_id
                });
            };

            actions.appendChild(remove);
        }

        card.append(top, bar);

        if (actions.children.length) {
            card.appendChild(actions);
        }

        container.appendChild(card);
    });
}

function startVoting() {
    if (currentIsOwner) socket.emit("voting_start");
}

function closeVoting() {
    if (currentIsOwner) socket.emit("voting_close");
}

// ==========================================
// ПЛЕЕР
// ==========================================

function updateProgress() {
    const duration = audioPlayer.duration || 0;
    const current = audioPlayer.currentTime || 0;

    document.getElementById("currentTime").textContent =
        formatTime(current);

    document.getElementById("duration").textContent =
        formatTime(duration);

    progressBar.max = duration || 100;
    progressBar.value = Math.min(current, duration || 100);
}

audioPlayer.addEventListener("timeupdate", updateProgress);
audioPlayer.addEventListener("loadedmetadata", updateProgress);
audioPlayer.addEventListener("durationchange", updateProgress);

function updatePlayButton() {
    document.getElementById("playPauseButton").textContent =
        audioPlayer.paused ? "▶" : "Ⅱ";

    document.getElementById("playbackStatus").textContent =
        audioPlayer.paused ? "На паузе" : "Воспроизводится";
}

function sendPlayback(action) {
    if (!currentRoom || !currentIsOwner) return;
    if (!currentTrackId || !socket.connected) return;
    if (applyingRemoteState) return;

    socket.emit("playback_action", {
        action,
        track_id: currentTrackId,
        position: audioPlayer.currentTime
    });
}

function playTrack(track) {
    if (!track || !track.id || !track.url) return;

    if (currentRoom && !currentIsOwner) {
        setMessage(
            "libraryMessage",
            "Включать музыку может только создатель комнаты",
            "error"
        );
        return;
    }

    const trackId = String(track.id);

    // Не разрешаем запускать композицию, удалённую ранее.
    if (removedTrackIds.has(trackId)) {
        setMessage(
            "playerMessage",
            "Эта композиция уже удалена из библиотеки",
            "error"
        );
        return;
    }

    playbackGeneration++;

    currentTrackId = track.id;

    audioPlayer.src = track.url;
    audioPlayer.load();

    document.getElementById("currentTrack").textContent =
        track.title || "Без названия";

    document.getElementById("playerHint").textContent =
        "Сейчас играет";

    audioPlayer.play().catch(() => {
        setMessage(
            "playerMessage",
            "Не удалось запустить воспроизведение",
            "error"
        );
    });
}

function togglePlayback() {
    if (!currentIsOwner || !currentRoom) return;

    if (audioPlayer.paused) {
        audioPlayer.play().catch(() => {
            document.getElementById("playbackStatus").textContent =
                "Не удалось запустить";
        });
    } else {
        audioPlayer.pause();
    }
}

audioPlayer.addEventListener("play", () => {
    updatePlayButton();
    sendPlayback("play");
});

audioPlayer.addEventListener("pause", () => {
    updatePlayButton();
    sendPlayback("pause");
});

progressBar.addEventListener("input", () => {
    if (!currentIsOwner || !currentRoom) return;

    document.getElementById("currentTime").textContent =
        formatTime(Number(progressBar.value));
});

progressBar.addEventListener("change", () => {
    if (!currentIsOwner || !currentRoom) return;

    audioPlayer.currentTime = Number(progressBar.value);
    sendPlayback("seek");
});

// ==========================================
// СИНХРОНИЗАЦИЯ ВОСПРОИЗВЕДЕНИЯ
// ==========================================

async function applyPlayback(data) {
    if (!data || !data.track_url) return;

    const incomingTrackId = String(data.track_id ?? "");

    if (!incomingTrackId) return;

    // Не принимаем запоздавшее событие для удалённого трека.
    if (removedTrackIds.has(incomingTrackId)) {
        console.warn(
            "[PLAYER] Игнорируем синхронизацию удалённого трека:",
            incomingTrackId
        );
        return;
    }

    // Каждая новая команда синхронизации отменяет предыдущую.
    playbackGeneration++;
    const myGeneration = playbackGeneration;

    applyingRemoteState = true;
    clearTimeout(applyingRemoteTimer);

    const position = Math.max(0, Number(data.position) || 0);

    const isPlaying =
        data.playing === true || data.playing === "true";

    const trackUrl = new URL(
        data.track_url,
        window.location.href
    ).href;

    currentTrackId = data.track_id;

    document.getElementById("currentTrack").textContent =
        data.track_title || "Без названия";

    document.getElementById("playerHint").textContent =
        "Сейчас играет";

    try {
        if (audioPlayer.src !== trackUrl) {
            audioPlayer.src = trackUrl;
            audioPlayer.load();

            await new Promise(resolve => {
                if (audioPlayer.readyState >= 1) {
                    resolve();
                    return;
                }

                audioPlayer.addEventListener(
                    "loadedmetadata",
                    resolve,
                    { once: true }
                );

                audioPlayer.addEventListener(
                    "error",
                    resolve,
                    { once: true }
                );
            });
        }

        // Пока загружалась музыка, могла прийти команда удаления
        // или более новая команда воспроизведения.
        if (myGeneration !== playbackGeneration) return;

        if (removedTrackIds.has(incomingTrackId)) return;

        if (
            audioPlayer.readyState >= 1 &&
            Math.abs(audioPlayer.currentTime - position) > 1
        ) {
            audioPlayer.currentTime = position;
        }

        if (isPlaying) {
            try {
                await audioPlayer.play();

                // Проверяем состояние ещё раз после await.
                if (
                    myGeneration !== playbackGeneration ||
                    removedTrackIds.has(incomingTrackId)
                ) {
                    audioPlayer.pause();
                    return;
                }

            } catch {
                if (myGeneration === playbackGeneration) {
                    document.getElementById("playbackStatus").textContent =
                        "Нажми на страницу, чтобы разрешить воспроизведение";
                }
            }
        } else {
            audioPlayer.pause();
        }

    } catch (error) {
        console.error("Ошибка синхронизации:", error);

    } finally {
        // Устаревшая операция не должна менять состояние новой.
        if (myGeneration === playbackGeneration) {
            updateProgress();
            updatePlayButton();

            applyingRemoteTimer = setTimeout(() => {
                if (myGeneration === playbackGeneration) {
                    applyingRemoteState = false;
                }
            }, 500);
        }
    }
}

socket.on("playback_changed", data => {
    applyPlayback(data);
});

// ==========================================
// ЗАВЕРШЕНИЕ ТРЕКА
// ==========================================

audioPlayer.addEventListener("ended", () => {
    if (currentRoom && currentIsOwner && playbackQueue.length > 0) {
        playNextFromQueue();
    }
});

// ==========================================
// ЗАПУСК
// ==========================================

updateConnection(socket.connected);
updateRoomInterface();
loadTracks();
