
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
let currentTrackType = "mp3";
let currentYoutubeId = null;

let ownerToken = null;
let ownerTokenRoom = null;

let roomMembers = [];
let votingState = { active: false, total_votes: 0, candidates: [] };
let proposals = [];
let playbackQueue = [];

let applyingRemoteState = false;
let applyingRemoteTimer = null;
let playbackGeneration = 0;

const removedTrackIds = new Set();

// YouTube player state
let youtubePlayer = null;
let youtubeApiReady = false;
let youtubePlayerReady = false;
let youtubeReadyPromise = null;
let youtubeReadyResolve = null;
let youtubeProgressTimer = null;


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

function getYoutubeId(track) {
    if (!track) return null;

    if (track.youtube_id) {
        return String(track.youtube_id);
    }

    const url = String(track.url || "");

    try {
        const parsed = new URL(url);
        const host = parsed.hostname.toLowerCase();

        if (host === "youtu.be" || host === "www.youtu.be") {
            return parsed.pathname.split("/").filter(Boolean)[0] || null;
        }

        if (
            host === "youtube.com" ||
            host === "www.youtube.com" ||
            host === "m.youtube.com" ||
            host === "music.youtube.com"
        ) {
            if (parsed.pathname === "/watch") {
                return parsed.searchParams.get("v");
            }

            const parts = parsed.pathname.split("/").filter(Boolean);

            if (
                parts.length >= 2 &&
                ["embed", "shorts", "live"].includes(parts[0])
            ) {
                return parts[1];
            }
        }
    } catch {
        return null;
    }

    return null;
}

function isYoutubeTrack(track) {
    return track?.track_type === "youtube" ||
        Boolean(track?.youtube_id);
}


// ==========================================
// YOUTUBE PLAYER API
// ==========================================

function initializeYoutubeUI() {
    // Создаём контейнер плеера, если его нет в HTML.
    let container = document.getElementById("youtubePlayerContainer");

    if (!container) {
        container = document.createElement("div");
        container.id = "youtubePlayerContainer";
        container.className = "youtube-player-container hidden";

        const playerBar = document.querySelector(".player-bar");

        if (playerBar) {
            playerBar.prepend(container);
        } else {
            document.body.appendChild(container);
        }
    }

    let playerElement = document.getElementById("youtubePlayer");

    if (!playerElement) {
        playerElement = document.createElement("div");
        playerElement.id = "youtubePlayer";
        container.appendChild(playerElement);
    }

    // Добавляем необходимые стили, если они ещё не заданы в CSS.
    if (!document.getElementById("youtubeDynamicStyles")) {
        const style = document.createElement("style");
        style.id = "youtubeDynamicStyles";

        style.textContent = `
            .youtube-player-container {
                width: min(360px, 100%);
                margin: 0 auto 10px;
                overflow: hidden;
                border-radius: 12px;
                background: #000;
                aspect-ratio: 16 / 9;
            }

            .youtube-player-container.hidden {
                display: none !important;
            }

            .youtube-player-container iframe {
                width: 100%;
                height: 100%;
                border: 0;
            }

            .youtube-proposal-form {
                display: grid;
                gap: 9px;
                margin-top: 14px;
                padding: 12px;
                border: 1px solid var(--border, #223958);
                border-radius: 12px;
                background: var(--panel2, #14233c);
            }

            .youtube-proposal-form input {
                width: 100%;
                box-sizing: border-box;
            }

            .youtube-proposal-form button {
                width: 100%;
            }

            .youtube-source-label {
                display: inline-block;
                margin-top: 5px;
                color: var(--cyan, #45d5ff);
                font-size: 11px;
            }
        `;

        document.head.appendChild(style);
    }

    // Форма YouTube-предложения создаётся рядом с загрузкой MP3.
    if (!document.getElementById("youtubeProposalForm")) {
        const fileInput = document.getElementById("proposalFile");

        const form = document.createElement("div");
        form.id = "youtubeProposalForm";
        form.className = "youtube-proposal-form";

        const heading = document.createElement("strong");
        heading.textContent = "Предложить видео с YouTube";

        const titleInput = document.createElement("input");
        titleInput.id = "youtubeProposalTitle";
        titleInput.type = "text";
        titleInput.maxLength = 150;
        titleInput.placeholder = "Название композиции (необязательно)";

        const urlInput = document.createElement("input");
        urlInput.id = "youtubeProposalUrl";
        urlInput.type = "url";
        urlInput.placeholder = "https://www.youtube.com/watch?v=...";

        const button = document.createElement("button");
        button.type = "button";
        button.className = "secondary";
        button.textContent = "Отправить YouTube-ссылку";
        button.onclick = submitYoutubeProposal;

        form.append(
            heading,
            titleInput,
            urlInput,
            button
        );

        if (fileInput?.parentElement) {
            fileInput.parentElement.after(form);
        } else {
            document.getElementById("proposalList")?.before(form);
        }
    }

    loadYoutubeApi();
}

function loadYoutubeApi() {
    if (window.YT && window.YT.Player) {
        youtubeApiReady = true;
        createYoutubePlayer();
        return;
    }

    if (document.getElementById("youtubeIframeApi")) {
        return;
    }

    const script = document.createElement("script");
    script.id = "youtubeIframeApi";
    script.src = "https://www.youtube.com/iframe_api";
    script.async = true;

    document.head.appendChild(script);
}

window.onYouTubeIframeAPIReady = function () {
    youtubeApiReady = true;
    createYoutubePlayer();
};

function createYoutubePlayer() {
    if (!youtubeApiReady || !window.YT?.Player) return;
    if (youtubePlayer) return;

    youtubePlayer = new YT.Player("youtubePlayer", {
        width: "100%",
        height: "100%",

        playerVars: {
            autoplay: 0,
            controls: 1,
            playsinline: 1,
            rel: 0
        },

        events: {
            onReady: () => {
    youtubePlayerReady = true;

    if (youtubeReadyResolve) {
        youtubeReadyResolve();
        youtubeReadyResolve = null;
    }

    updateYoutubePermissions();
    updateYoutubeProgress();
},

            onStateChange: event => {
    updateYoutubeProgress();

    // Синхронизация управления через кнопки YouTube.
    // Не отправляем обратно состояния, полученные от сервера.
    if (
        currentRoom &&
        currentIsOwner &&
        !applyingRemoteState &&
        currentTrackType === "youtube" &&
        currentTrackId &&
        socket.connected
    ) {
        if (event.data === YT.PlayerState.PLAYING) {
            sendPlayback("play", getCurrentPosition());
        } else if (event.data === YT.PlayerState.PAUSED) {
            sendPlayback("pause", getCurrentPosition());
        }
    }

    if (event.data === YT.PlayerState.ENDED) {
        if (
            currentRoom &&
            currentIsOwner &&
            playbackQueue.length > 0
        ) {
            playNextFromQueue();
        }
    }

    updatePlayButton();
},

            onError: event => {
    console.error("Ошибка YouTube Player:", event.data);

    const messages = {
        2: "Некорректная ссылка или ID YouTube-видео",
        5: "Видео не удалось воспроизвести в HTML5-плеере",
        100: "Видео удалено, скрыто или недоступно",
        101: "Автор видео запретил воспроизведение на сторонних сайтах",
        150: "Автор видео запретил воспроизведение на сторонних сайтах",
        153: "YouTube не получил данные для проверки источника"
    };

    const message = messages[event.data] ||
        "YouTube не разрешает воспроизведение этого видео";

    const status = document.getElementById("playbackStatus");

    if (status) {
        status.textContent = message;
    }

    setMessage("playerMessage", message, "error");

    if (
        currentRoom &&
        currentIsOwner &&
        currentTrackId &&
        socket.connected &&
        !applyingRemoteState
    ) {
        sendPlayback("pause", getCurrentPosition());
    }
}
        }
    });
}
function updateYoutubePermissions() {
    const iframe = document.querySelector(
        "#youtubePlayerContainer iframe"
    );

    if (!iframe) return;

    // Участник видит плеер, но не может управлять им напрямую.
    iframe.style.pointerEvents =
        currentRoom && !currentIsOwner ? "none" : "auto";
}
function waitForYoutubePlayer() {
    if (youtubePlayerReady && youtubePlayer) {
        return Promise.resolve();
    }

    if (!youtubeReadyPromise) {
        youtubeReadyPromise = new Promise(resolve => {
            youtubeReadyResolve = resolve;
        });
    }

    return youtubeReadyPromise;
}

async function playYoutubeVideo(
    youtubeId,
    position = 0,
    playing = true,
    forceLoad = false
) {
    if (!youtubeId) {
        throw new Error("Не указан ID YouTube-видео");
    }

    if (!youtubeApiReady) {
        loadYoutubeApi();
    }

    await waitForYoutubePlayer();

    const container = document.getElementById("youtubePlayerContainer");
    container?.classList.remove("hidden");

    if (audioPlayer) {
        audioPlayer.pause();
        audioPlayer.removeAttribute("src");
        audioPlayer.load();
    }

    const differentVideo = currentYoutubeId !== youtubeId;

    if (forceLoad || differentVideo) {
        currentYoutubeId = youtubeId;

        if (playing) {
            youtubePlayer.loadVideoById({
                videoId: youtubeId,
                startSeconds: position
            });
        } else {
            youtubePlayer.cueVideoById({
                videoId: youtubeId,
                startSeconds: position
            });
        }
    } else {
        const currentTime = youtubePlayer.getCurrentTime() || 0;

        if (Math.abs(currentTime - position) > 1.5) {
            youtubePlayer.seekTo(position, true);
        }

        if (playing) {
            youtubePlayer.playVideo();
        } else {
            youtubePlayer.pauseVideo();
        }
    }

    if (playing) {
        youtubePlayer.playVideo();
    } else {
        youtubePlayer.pauseVideo();
    }

    startYoutubeProgress();
}

function stopYoutubeVideo() {
    if (youtubePlayer && youtubePlayerReady) {
        youtubePlayer.stopVideo();
    }

    currentYoutubeId = null;

    document.getElementById("youtubePlayerContainer")
        ?.classList.add("hidden");

    stopYoutubeProgress();
}

function startYoutubeProgress() {
    stopYoutubeProgress();

    youtubeProgressTimer = setInterval(() => {
        if (
            currentTrackType !== "youtube" ||
            !youtubePlayer ||
            !youtubePlayerReady
        ) {
            return;
        }

        updateYoutubeProgress();
    }, 500);
}

function stopYoutubeProgress() {
    if (youtubeProgressTimer) {
        clearInterval(youtubeProgressTimer);
        youtubeProgressTimer = null;
    }
}

function updateYoutubeProgress() {
    if (
        currentTrackType !== "youtube" ||
        !youtubePlayer ||
        !youtubePlayerReady
    ) {
        return;
    }

    const current = youtubePlayer.getCurrentTime() || 0;
    const duration = youtubePlayer.getDuration() || 0;

    document.getElementById("currentTime").textContent =
        formatTime(current);

    document.getElementById("duration").textContent =
        formatTime(duration);

    progressBar.max = duration || 100;
    progressBar.value = Math.min(current, duration || 100);

    updatePlayButton();
}


// ==========================================
// КОМНАТА
// ==========================================

function updateRoomInterface() {
    document.getElementById("roomSetup").classList.toggle(
        "hidden",
        Boolean(currentRoom)
    );

    document.getElementById("roomConnected").classList.toggle(
        "hidden",
        !currentRoom
    );

    document.getElementById("headerRoomCode").textContent =
        currentRoom || "НЕ ПОДКЛЮЧЕНА";

    document.getElementById("roomStatus").textContent =
        currentRoom ? "В комнате" : "Не подключён";

    document.getElementById("roomStatus").classList.toggle(
        "online",
        Boolean(currentRoom)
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
        "hidden",
        !currentIsOwner || !currentRoom
    );

    progressBar.disabled = !(currentIsOwner && currentRoom);

    document.getElementById("votingOwnerControls").classList.toggle(
        "hidden",
        !currentIsOwner
    );

    renderUsers();
    renderVoting();
    renderQueue();
    loadTracks();
    updateYoutubePermissions();
}
const stopButton = document.getElementById("stopButton");

if (stopButton) {
    stopButton.classList.toggle(
        "hidden",
        !currentIsOwner || !currentRoom || !currentTrackId
    );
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
        const response = await fetch("/api/rooms", {
            method: "POST"
        });

        const result = await response.json();

        if (!response.ok) {
            throw new Error(
                result.detail || "Не удалось создать комнату"
            );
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

    document.getElementById("roomRole").textContent =
        currentIsOwner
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
    currentTrackType = "mp3";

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

    stopYoutubeVideo();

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
                <h3></h3>
                <p></p>

                <div class="confirm-actions">
                    <button class="secondary" id="confirmCancel">
                        Отмена
                    </button>

                    <button class="danger" id="confirmAccept"></button>
                </div>
            </div>
        </div>
    `;

    modal.querySelector("h3").textContent = title;
    modal.querySelector("p").textContent = description;
    modal.querySelector("#confirmAccept").textContent = confirmText;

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
    setMessage(
        "chatMessageStatus",
        data?.message || "Ошибка отправки",
        "error"
    );
});

function sendChatMessage() {
    if (!currentRoom) return;

    const text = chatInput.value.trim();

    if (!text) return;

    if (text.length > 500) {
        setMessage(
            "chatMessageStatus",
            "Сообщение слишком длинное",
            "error"
        );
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

        const source = document.createElement("span");
        source.className = "youtube-source-label";
        source.textContent = isYoutubeTrack(track)
            ? "YOUTUBE"
            : "MP3";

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

        card.append(title, source, actions);
        container.appendChild(card);
    });
}

function proposeTrack(trackId) {
    if (!currentRoom) {
        setMessage(
            "libraryMessage",
            "Сначала войди в комнату",
            "error"
        );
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
    setMessage(
        "libraryMessage",
        data?.message || (
            data?.success
                ? "Композиция удалена"
                : "Не удалось удалить композицию"
        ),
        data?.success ? "success" : "error"
    );
});


// ==========================================
// УДАЛЕНИЕ ТЕКУЩЕГО ТРЕКА
// ==========================================

function stopRemovedTrack(trackId) {
    if (trackId === undefined || trackId === null) return;

    const removedId = String(trackId);

    if (
        currentTrackId !== null &&
        String(currentTrackId) !== removedId
    ) {
        return;
    }

    removedTrackIds.add(removedId);
    playbackGeneration++;

    applyingRemoteState = true;
    clearTimeout(applyingRemoteTimer);

    audioPlayer.pause();
    audioPlayer.removeAttribute("src");
    audioPlayer.load();

    stopYoutubeVideo();

    currentTrackId = null;
    currentTrackType = "mp3";

    document.getElementById("currentTrack").textContent =
        "Композиция не выбрана";

    document.getElementById("playerHint").textContent =
        "Ожидание музыки";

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

    stopRemovedTrack(data.track_id);
});


// ==========================================
// ЗАГРУЗКА MP3
// ==========================================

async function uploadProposal() {
    if (!currentRoom) {
        setMessage(
            "proposalMessage",
            "Сначала войди в комнату",
            "error"
        );
        return;
    }

    const input = document.getElementById("proposalFile");
    const file = input?.files?.[0];

    if (!file) {
        setMessage(
            "proposalMessage",
            "Выбери MP3-файл",
            "error"
        );
        return;
    }

    if (!file.name.toLowerCase().endsWith(".mp3")) {
        setMessage(
            "proposalMessage",
            "Можно загружать только MP3",
            "error"
        );
        return;
    }

    if (file.size > 30 * 1024 * 1024) {
        setMessage(
            "proposalMessage",
            "Максимальный размер — 30 МБ",
            "error"
        );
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
        setMessage(
            "proposalMessage",
            "Ошибка чтения файла",
            "error"
        );
    }
}

socket.on("track_upload_result", data => {
    if (data?.success) {
        setMessage(
            "proposalMessage",
            data.message,
            "success"
        );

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
// ПРЕДЛОЖЕНИЕ YOUTUBE
// ==========================================

function submitYoutubeProposal() {
    if (!currentRoom) {
        setMessage(
            "proposalMessage",
            "Сначала войди в комнату",
            "error"
        );
        return;
    }

    const urlInput = document.getElementById("youtubeProposalUrl");
    const titleInput = document.getElementById("youtubeProposalTitle");

    const url = urlInput.value.trim();
    const title = titleInput.value.trim();

    if (!url) {
        setMessage(
            "proposalMessage",
            "Вставь ссылку на YouTube",
            "error"
        );
        return;
    }

    socket.emit("youtube_proposal_create", {
        url,
        title
    });

    setMessage(
        "proposalMessage",
        "Отправляем YouTube-ссылку на рассмотрение..."
    );
}

socket.on("youtube_proposal_result", data => {
    setMessage(
        "proposalMessage",
        data?.message || "YouTube-предложение отправлено",
        data?.success ? "success" : "error"
    );

    if (data?.success) {
        document.getElementById("youtubeProposalUrl").value = "";
        document.getElementById("youtubeProposalTitle").value = "";
    }
});


// ==========================================
// ОЧЕРЕДЬ
// ==========================================

function addTrackToQueue(trackId) {
    if (!currentRoom) {
        setMessage(
            "libraryMessage",
            "Сначала войди в комнату",
            "error"
        );
        return;
    }

    socket.emit("queue_add", { track_id: trackId });

    setMessage(
        "libraryMessage",
        "Добавляем композицию в очередь..."
    );
}

function handleQueueUpdate(data) {
    playbackQueue = Array.isArray(data) ? data : [];
    renderQueue();
}

socket.on("queue_update", handleQueueUpdate);
socket.on("queue_updated", handleQueueUpdate);

socket.on("queue_error", data => {
    setMessage(
        "queueMessage",
        data?.message || "Ошибка очереди",
        "error"
    );
});

function renderQueue() {
    const container = document.getElementById("queueList");

    if (!container) return;

    container.replaceChildren();

    const count = document.getElementById("queueCount");

    if (count) {
        count.textContent = playbackQueue.length;
    }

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
        meta.textContent = isYoutubeTrack(track)
            ? "YouTube · " + (index === 0 ? "Следующая композиция" : "В очереди")
            : index === 0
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

    socket.emit("queue_move", {
        track_id: trackId,
        position
    });
}

function removeQueueTrack(trackId) {
    if (!currentIsOwner || !currentRoom) return;

    socket.emit("queue_remove", {
        track_id: trackId
    });
}

function playNextFromQueue() {
    if (!currentIsOwner || !currentRoom) return;

    socket.emit("queue_play_next");
}


// ==========================================
// ПРЕДЛОЖЕНИЯ
// ==========================================

socket.on("proposal_error", data => {
    setMessage(
        "proposalMessage",
        data?.message || "Ошибка предложения",
        "error"
    );
});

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
        title.textContent = proposal.title || "Без названия";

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
            "Предложил: " + (proposal.username || "Участник") +
            (
                proposal.track_type === "youtube"
                    ? " · YouTube"
                    : " · MP3"
            );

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
    setMessage(
        "votingMessage",
        data?.message || "Ошибка голосования",
        "error"
    );
});

function renderVoting() {
    const container = document.getElementById("candidateList");

    if (!container) return;

    container.replaceChildren();

    const candidates = votingState.candidates || [];
    const totalVotes = votingState.total_votes || 0;
    const active = votingState.active === true;

    const status = document.getElementById("votingStatus");

    status.textContent = active
        ? "Идёт голосование"
        : "Завершено";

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
        title.textContent = candidate.title || "Без названия";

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
                url: candidate.url,
                track_type: candidate.track_type,
                youtube_id: candidate.youtube_id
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
    if (currentIsOwner) {
        socket.emit("voting_start");
    }
}

function closeVoting() {
    if (currentIsOwner) {
        socket.emit("voting_close");
    }
}


// ==========================================
// ПЛЕЕР: ОБЩИЕ ФУНКЦИИ
// ==========================================

function updateProgress() {
    if (currentTrackType === "youtube") {
        updateYoutubeProgress();
        return;
    }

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
    let playing = false;

    if (currentTrackType === "youtube") {
        if (youtubePlayer && youtubePlayerReady && window.YT) {
            playing =
                youtubePlayer.getPlayerState() === YT.PlayerState.PLAYING;
        }
    } else {
        playing = !audioPlayer.paused;
    }

    document.getElementById("playPauseButton").textContent =
        playing ? "Ⅱ" : "▶";

    document.getElementById("playbackStatus").textContent =
        playing ? "Воспроизводится" : "На паузе";
}

function getCurrentPosition() {
    if (
        currentTrackType === "youtube" &&
        youtubePlayer &&
        youtubePlayerReady
    ) {
        return youtubePlayer.getCurrentTime() || 0;
    }

    return audioPlayer.currentTime || 0;
}

function sendPlayback(action, position = null) {
    if (!currentRoom || !currentIsOwner) return;
    if (!currentTrackId || !socket.connected) return;
    if (applyingRemoteState) return;

    socket.emit("playback_action", {
        action,
        track_id: currentTrackId,
        position: position === null
            ? getCurrentPosition()
            : position
    });
}

async function playTrack(track) {
    if (!track || !track.id) return;

    if (currentRoom && !currentIsOwner) {
        setMessage(
            "libraryMessage",
            "Включать музыку может только создатель комнаты",
            "error"
        );
        return;
    }

    const trackId = String(track.id);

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
    currentTrackType = isYoutubeTrack(track) ? "youtube" : "mp3";

    document.getElementById("currentTrack").textContent =
        track.title || "Без названия";

    document.getElementById("playerHint").textContent =
        "Сейчас играет";

    if (currentTrackType === "youtube") {
        const youtubeId = getYoutubeId(track);

        if (!youtubeId) {
            setMessage(
                "playerMessage",
                "Не удалось определить YouTube-видео",
                "error"
            );
            return;
        }

        if (currentRoom) {
            sendPlayback("play", 0);
            return;
        }

        try {
            await playYoutubeVideo(
                youtubeId,
                0,
                true,
                true
            );
        } catch (error) {
            console.error(error);

            setMessage(
                "playerMessage",
                "Не удалось запустить YouTube-видео",
                "error"
            );
        }

        return;
    }

    stopYoutubeVideo();

    if (currentRoom) {
        sendPlayback("play", 0);
        return;
    }

    audioPlayer.src = track.url;
    audioPlayer.load();

    audioPlayer.play().catch(() => {
        setMessage(
            "playerMessage",
            "Не удалось запустить воспроизведение",
            "error"
        );
    });
}

async function togglePlayback() {
    if (!currentIsOwner || !currentRoom) return;

    if (currentTrackType === "youtube") {
        if (!youtubePlayer || !youtubePlayerReady) return;

        const state = youtubePlayer.getPlayerState();
        const isPlaying = state === YT.PlayerState.PLAYING;

        sendPlayback(
            isPlaying ? "pause" : "play",
            getCurrentPosition()
        );

        return;
    }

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

    const position = Number(progressBar.value);

    if (currentTrackType === "youtube") {
        if (youtubePlayer && youtubePlayerReady) {
            youtubePlayer.seekTo(position, true);
            sendPlayback("seek", position);
        }
    } else {
        audioPlayer.currentTime = position;
        sendPlayback("seek", position);
    }
});


// ==========================================
// СИНХРОНИЗАЦИЯ ВОСПРОИЗВЕДЕНИЯ
// ==========================================

async function applyPlayback(data) {
    if (!data) return;

    const incomingTrackId = String(data.track_id ?? "");

    // Сервер может отправить stop с пустой ссылкой.
    if (
        data.action === "stop" ||
        !data.track_url
    ) {
        playbackGeneration++;

        applyingRemoteState = true;
        clearTimeout(applyingRemoteTimer);

        audioPlayer.pause();
        audioPlayer.removeAttribute("src");
        audioPlayer.load();

        stopYoutubeVideo();

        currentTrackId = null;
        currentTrackType = "mp3";

        document.getElementById("currentTrack").textContent =
            "Композиция не выбрана";

        document.getElementById("playerHint").textContent =
            "Ожидание музыки";

        document.getElementById("currentTime").textContent = "0:00";
        document.getElementById("duration").textContent = "0:00";

        progressBar.value = 0;

        document.getElementById("playbackStatus").textContent =
            "Остановлено";

        updatePlayButton();

        applyingRemoteTimer = setTimeout(() => {
            applyingRemoteState = false;
        }, 500);

        return;
    }

    if (!incomingTrackId) return;

    if (removedTrackIds.has(incomingTrackId)) {
        console.warn(
            "[PLAYER] Игнорируем удалённый трек:",
            incomingTrackId
        );
        return;
    }

    playbackGeneration++;
    const myGeneration = playbackGeneration;

    applyingRemoteState = true;
    clearTimeout(applyingRemoteTimer);

    const position = Math.max(0, Number(data.position) || 0);

    const isPlaying =
        data.playing === true ||
        data.playing === "true";

    const trackType = data.track_type === "youtube"
        ? "youtube"
        : "mp3";

    currentTrackId = data.track_id;
    currentTrackType = trackType;

    document.getElementById("currentTrack").textContent =
        data.track_title || "Без названия";

    document.getElementById("playerHint").textContent =
        trackType === "youtube"
            ? "YouTube"
            : "Сейчас играет";

    try {
        if (trackType === "youtube") {
            const youtubeId = data.youtube_id || getYoutubeId({
                url: data.track_url
            });

            if (!youtubeId) {
                throw new Error("Некорректный YouTube ID");
            }

            audioPlayer.pause();

            await playYoutubeVideo(
                youtubeId,
                position,
                isPlaying,
                currentYoutubeId !== youtubeId
            );

        } else {
            stopYoutubeVideo();

            const trackUrl = new URL(
                data.track_url,
                window.location.href
            ).href;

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
        }

    } catch (error) {
        console.error("Ошибка синхронизации:", error);

    } finally {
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
// ЗАВЕРШЕНИЕ MP3
// ==========================================

audioPlayer.addEventListener("ended", () => {
    if (
        currentRoom &&
        currentIsOwner &&
        playbackQueue.length > 0
    ) {
        playNextFromQueue();
    }
});


// ==========================================
// ЗАПУСК
// ==========================================

initializeYoutubeUI();

updateConnection(socket.connected);
updateRoomInterface();
loadTracks();
