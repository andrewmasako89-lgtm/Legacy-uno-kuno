"use strict";

const DATABASE_NAME = "kodrixa-music";
const DATABASE_VERSION = 2;
const MAX_FILE_SIZE = 25 * 1024 * 1024;
const MAX_PHOTO_SIZE = 5 * 1024 * 1024;
const SESSION_KEY = "kodrixaArtistSession";
const SEARCH_HISTORY_KEY = "legacyMusicSearches";
const RELEASE_DELAY_MS = 24 * 60 * 60 * 1000;
const FREE_UPLOAD_LIMIT = 4;

let database;
let currentArtist = null;
let allTracks = [];
let allComments = [];
let libraryFilter = "all";
let searchTimer;
let releaseTimer;
const audioUrls = new Set();
const photoUrls = new Set();

const elements = {
    songList: document.getElementById("songList"),
    emptyLibrary: document.getElementById("emptyLibrary"),
    search: document.getElementById("songSearch"),
    authPanel: document.getElementById("authPanel"),
    artistDashboard: document.getElementById("artistDashboard"),
    message: document.getElementById("appMessage"),
    artistSongList: document.getElementById("artistSongList")
};

function openDatabase() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains("artists")) {
                db.createObjectStore("artists", { keyPath: "email" });
            }
            if (!db.objectStoreNames.contains("tracks")) {
                db.createObjectStore("tracks", { keyPath: "id" });
            }
            if (!db.objectStoreNames.contains("comments")) {
                db.createObjectStore("comments", { keyPath: "id" });
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("Could not open the music library."));
    });
}

function scheduleNextRelease() {
    window.clearTimeout(releaseTimer);
    const nextRelease = allTracks
        .filter(track => track.approved !== false && track.publishAt)
        .map(track => new Date(track.publishAt).getTime())
        .filter(time => time > Date.now())
        .sort((a, b) => a - b)[0];
    if (!nextRelease) return;
    releaseTimer = window.setTimeout(() => {
        refreshTracks().catch(error => showMessage(`Could not refresh scheduled songs: ${error.message}`, true));
    }, Math.min(nextRelease - Date.now() + 100, 2147483647));
}

function storeRequest(storeName, mode, action) {
    return new Promise((resolve, reject) => {
        const transaction = database.transaction(storeName, mode);
        const request = action(transaction.objectStore(storeName));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("The requested change could not be saved."));
        transaction.onabort = () => reject(transaction.error || new Error("The change could not be saved."));
    });
}

function getAll(storeName) {
    return storeRequest(storeName, "readonly", store => store.getAll());
}

function getByKey(storeName, key) {
    return storeRequest(storeName, "readonly", store => store.get(key));
}

function saveRecord(storeName, record) {
    return storeRequest(storeName, "readwrite", store => store.put(record));
}

function saveTrackWithArtist(track, artist) {
    return new Promise((resolve, reject) => {
        const transaction = database.transaction(["tracks", "artists"], "readwrite");
        transaction.objectStore("tracks").put(track);
        transaction.objectStore("artists").put(artist);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error || new Error("The song could not be uploaded."));
        transaction.onabort = () => reject(transaction.error || new Error("The song upload was cancelled."));
    });
}

function showMessage(text, isError) {
    elements.message.textContent = text;
    elements.message.classList.toggle("error", Boolean(isError));
}

function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

function formatNumber(number) {
    return new Intl.NumberFormat().format(number || 0);
}

function revokeAudioUrls() {
    audioUrls.forEach(url => URL.revokeObjectURL(url));
    audioUrls.clear();
}

async function refreshTracks() {
    [allTracks, allComments] = await Promise.all([getAll("tracks"), getAll("comments")]);
    renderPublicTracks();
    renderArtistTracks();
    renderStats();
    renderRankings();
    scheduleNextRelease();
}

function isPublicTrack(track, now) {
    return track.approved !== false && (!track.publishAt || new Date(track.publishAt).getTime() <= now);
}

function getPublicTracks() {
    const now = Date.now();
    return allTracks.filter(track => isPublicTrack(track, now));
}

function renderStats() {
    const publicTracks = getPublicTracks();
    document.getElementById("songCount").textContent = formatNumber(publicTracks.length);
    document.getElementById("playCount").textContent = formatNumber(
        publicTracks.reduce((total, track) => total + (track.plays || 0), 0)
    );
    document.getElementById("downloadCount").textContent = formatNumber(
        publicTracks.reduce((total, track) => total + (track.downloads || 0), 0)
    );

    const ownTracks = currentArtist
        ? allTracks.filter(track => track.artistEmail === currentArtist.email)
        : [];
    document.getElementById("artistSongCount").textContent = formatNumber(ownTracks.length);
    document.getElementById("artistPlayCount").textContent = formatNumber(
        ownTracks.reduce((total, track) => total + (track.plays || 0), 0)
    );
    document.getElementById("artistDownloadCount").textContent = formatNumber(
        ownTracks.reduce((total, track) => total + (track.downloads || 0), 0)
    );

    if (currentArtist) {
        const submissionCount = allTracks.filter(track => track.artistEmail === currentArtist.email).length;
        const needsPayment = submissionCount >= FREE_UPLOAD_LIMIT && !currentArtist.paymentApproved;
        document.getElementById("paymentGate").classList.toggle("hidden", !needsPayment);
        document.getElementById("uploadForm").classList.toggle("hidden", needsPayment);
        document.getElementById("paymentStatus").textContent =
            "After four free submissions, pay K20 and contact the admin. Approval must be recorded on the production server.";
    }
}

function renderPublicTracks() {
    revokeAudioUrls();
    elements.songList.replaceChildren();
    const query = elements.search.value.trim().toLocaleLowerCase();
    const publicTracks = getPublicTracks();
    const visibleTracks = publicTracks.filter(track =>
        (libraryFilter !== "ai" || track.aiGenerated) &&
        `${track.title} ${track.artistName} ${track.genre || ""}`.toLocaleLowerCase().includes(query)
    );
    elements.emptyLibrary.classList.toggle("hidden", visibleTracks.length > 0);
    if (publicTracks.length > 0 && visibleTracks.length === 0) {
        elements.emptyLibrary.textContent = "No songs match your search.";
        elements.emptyLibrary.classList.remove("hidden");
    } else if (libraryFilter === "ai") {
        elements.emptyLibrary.textContent = "No public AI-generated songs yet.";
    } else {
        elements.emptyLibrary.textContent = "No songs yet. Be the first artist to share one.";
    }

    visibleTracks.forEach(track => {
        const card = createElement("article", "song-card");
        const cover = createElement("div", "song-cover", "♫");
        cover.setAttribute("aria-hidden", "true");
        const details = createElement("div", "song-details");
        details.append(
            createElement("h3", "", track.title),
            createElement("p", "song-artist", `${track.artistName} · ${[track.country, track.state].filter(Boolean).join(", ")}`)
        );
        if (track.genre) details.append(createElement("span", "genre-tag", track.genre));
        if (track.aiGenerated) details.append(createElement("span", "genre-tag ai-tag", "AI-generated"));

        const audio = document.createElement("audio");
        audio.controls = true;
        audio.preload = "none";
        audio.setAttribute("aria-label", `Play ${track.title} by ${track.artistName}`);
        const audioUrl = URL.createObjectURL(track.audio);
        audioUrls.add(audioUrl);
        audio.src = audioUrl;
        let counted = false;
        audio.addEventListener("play", async () => {
            if (counted) return;
            counted = true;
            try {
                const current = await getByKey("tracks", track.id);
                if (!current) return;
                current.plays = current.plays || 0;
                current.playEvents = current.playEvents || [];
                current.playEvents.push(new Date().toISOString());
                current.plays += 1;
                await saveRecord("tracks", current);
                const cached = allTracks.find(item => item.id === current.id);
                if (cached) cached.plays = current.plays;
                updatePublicMetrics(current);
                renderArtistTracks();
                renderStats();
                renderRankings();
            } catch (error) {
                showMessage(`Could not update play count: ${error.message}`, true);
            }
        });

        const metrics = createElement("div", "song-metrics");
        metrics.dataset.trackId = track.id;
        metrics.append(
            createElement("span", "", `${formatNumber(track.plays)} plays`),
            createElement("span", "", `${formatNumber(track.downloads)} downloads`)
        );
        const downloadButton = createElement("button", "download-button", "Download");
        downloadButton.type = "button";
        downloadButton.addEventListener("click", () => downloadTrack(track.id));

        const copy = createElement("div", "song-copy");
        copy.append(details, audio, metrics);
        const comments = renderTrackComments(track);
        card.append(cover, copy, downloadButton, comments);
        elements.songList.append(card);
    });
}

function renderTrackComments(track) {
    const section = createElement("section", "track-comments");
    const heading = createElement("h4", "", "Comments");
    const list = createElement("div", "comment-list");
    const comments = allComments.filter(comment => comment.trackId === track.id);
    if (comments.length === 0) list.append(createElement("p", "comment-empty", "Be the first to comment."));
    comments.forEach(comment => {
        const item = createElement("article", "comment");
        item.append(
            createElement("strong", "", comment.name),
            createElement("p", "", comment.text)
        );
        list.append(item);
    });

    const form = createElement("form", "comment-form");
    form.dataset.trackId = track.id;
    const name = document.createElement("input");
    name.name = "name";
    name.maxLength = 60;
    name.placeholder = "Your name";
    name.setAttribute("aria-label", "Your name");
    name.required = true;
    const text = document.createElement("input");
    text.name = "comment";
    text.maxLength = 500;
    text.placeholder = "Write a comment";
    text.setAttribute("aria-label", "Write a comment");
    text.required = true;
    const submit = createElement("button", "comment-submit", "Comment");
    submit.type = "submit";
    form.append(name, text, submit);
    section.append(heading, list, form);
    return section;
}

function renderRankings() {
    const weekStart = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const publicTracks = getPublicTracks();
    const weeklyCount = events => (events || []).filter(event => {
        const time = new Date(event).getTime();
        return Number.isFinite(time) && time >= weekStart;
    }).length;
    renderRankingList("mostPlayedList", publicTracks, track => weeklyCount(track.playEvents), "plays");
    renderRankingList("mostDownloadedList", publicTracks, track => weeklyCount(track.downloadEvents), "downloads");

    const searches = readSearchHistory().filter(entry => new Date(entry.at).getTime() >= weekStart);
    const terms = new Map();
    searches.forEach(entry => terms.set(entry.term, (terms.get(entry.term) || 0) + 1));
    const list = document.getElementById("mostSearchedList");
    list.replaceChildren();
    const topTerms = Array.from(terms.entries()).sort((a, b) => b[1] - a[1]).slice(0, 5);
    if (topTerms.length === 0) list.append(createElement("li", "ranking-empty", "Searches from this week will appear here."));
    topTerms.forEach(([term, count]) => {
        const row = createElement("li", "ranking-item");
        row.append(createElement("span", "", term), createElement("strong", "", formatNumber(count)));
        list.append(row);
    });
}

function renderRankingList(elementId, tracks, countFor, metric) {
    const list = document.getElementById(elementId);
    list.replaceChildren();
    const ranked = tracks.map(track => ({ track, count: countFor(track) }))
        .filter(item => item.count > 0)
        .sort((a, b) => b.count - a.count)
        .slice(0, 5);
    if (ranked.length === 0) {
        list.append(createElement("li", "ranking-empty", `No ${metric} yet this week.`));
        return;
    }
    ranked.forEach(({ track, count }) => {
        const row = createElement("li", "ranking-item");
        row.append(
            createElement("span", "", `${track.title} · ${track.artistName}`),
            createElement("strong", "", `${formatNumber(count)} ${metric}`)
        );
        list.append(row);
    });
}

function readSearchHistory() {
    try {
        return JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) || "[]");
    } catch (error) {
        showMessage(`Could not read search history: ${error.message}`, true);
        return [];
    }
}

function recordSearch(term) {
    if (term.length < 2) return;
    const history = readSearchHistory();
    history.push({ term, at: new Date().toISOString() });
    try {
        localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(history.slice(-1000)));
        renderRankings();
    } catch (error) {
        showMessage(`Could not save search statistics: ${error.message}`, true);
    }
}

function renderArtistTracks() {
    if (!currentArtist) return;
    elements.artistSongList.replaceChildren();
    const ownTracks = allTracks.filter(track => track.artistEmail === currentArtist.email);
    if (ownTracks.length === 0) {
        elements.artistSongList.append(createElement("p", "hint", "Your uploaded songs and their stats will appear here."));
        return;
    }
    ownTracks.forEach(track => {
        const row = createElement("div", "artist-song-row");
        const name = createElement("div", "artist-song-name");
        name.append(createElement("strong", "", track.title));
        if (track.aiGenerated) name.append(createElement("span", "ai-tag", "AI-generated"));
        if (track.approved === false) {
            name.append(createElement("span", "track-status", "Awaiting payment approval"));
        } else if (track.publishAt && new Date(track.publishAt).getTime() > Date.now()) {
            name.append(createElement("span", "track-status", `Scheduled: ${new Date(track.publishAt).toLocaleString()}`));
        }
        const metrics = createElement(
            "span",
            "artist-song-metrics",
            `${formatNumber(track.plays)} plays · ${formatNumber(track.downloads)} downloads`
        );
        row.append(name, metrics);
        elements.artistSongList.append(row);
    });
}

function updatePublicMetrics(track) {
    const metrics = Array.from(elements.songList.querySelectorAll(".song-metrics"))
        .find(item => item.dataset.trackId === track.id);
    if (!metrics) return;
    metrics.replaceChildren(
        createElement("span", "", `${formatNumber(track.plays)} plays`),
        createElement("span", "", `${formatNumber(track.downloads)} downloads`)
    );
}

function setActiveArtist(artist) {
    currentArtist = artist;
    elements.authPanel.classList.toggle("hidden", Boolean(artist));
    elements.artistDashboard.classList.toggle("hidden", !artist);
    if (artist) {
        document.getElementById("signedInName").textContent = artist.artistName;
        document.getElementById("artistLocation").textContent =
            [artist.country, artist.state].filter(Boolean).join(", ");
        renderArtistPhoto(artist);
    } else {
        document.getElementById("artistLocation").textContent = "";
        document.getElementById("artistPhotoPreview").replaceChildren();
        photoUrls.forEach(url => URL.revokeObjectURL(url));
        photoUrls.clear();
    }
    renderArtistTracks();
    renderStats();
}

function renderArtistPhoto(artist) {
    const preview = document.getElementById("artistPhotoPreview");
    preview.replaceChildren();
    photoUrls.forEach(url => URL.revokeObjectURL(url));
    photoUrls.clear();
    if (!artist.photo) return;
    const url = URL.createObjectURL(artist.photo);
    photoUrls.add(url);
    const image = document.createElement("img");
    image.src = url;
    image.alt = `${artist.artistName} profile`;
    preview.append(image);
}

async function passwordDigest(password, salt) {
    if (!window.crypto || !window.crypto.subtle) {
        throw new Error("Secure password storage is unavailable in this browser. Open the site using HTTPS or localhost.");
    }
    const encoder = new TextEncoder();
    const key = await window.crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await window.crypto.subtle.deriveBits({
        name: "PBKDF2",
        salt: encoder.encode(salt),
        iterations: 120000,
        hash: "SHA-256"
    }, key, 256);
    return Array.from(new Uint8Array(bits), byte => byte.toString(16).padStart(2, "0")).join("");
}

function createSalt() {
    if (!window.crypto || !window.crypto.getRandomValues) {
        throw new Error("Secure account creation is unavailable in this browser. Open the site using HTTPS or localhost.");
    }
    const bytes = window.crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

function createTrackId() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function downloadTrack(id) {
    try {
        const track = await getByKey("tracks", id);
        if (!track) throw new Error("This song is no longer available.");
        track.downloads = (track.downloads || 0) + 1;
        track.downloadEvents = track.downloadEvents || [];
        track.downloadEvents.push(new Date().toISOString());
        await saveRecord("tracks", track);
        const url = URL.createObjectURL(track.audio);
        const link = document.createElement("a");
        link.href = url;
        link.download = track.fileName || `${track.title}.mp3`;
        document.body.append(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        const cached = allTracks.find(item => item.id === track.id);
        if (cached) cached.downloads = track.downloads;
        updatePublicMetrics(track);
        renderArtistTracks();
        renderStats();
        renderRankings();
        showMessage(`Downloaded at Legacy Music: "${track.title}".`, false);
    } catch (error) {
        showMessage(`Download failed: ${error.message}`, true);
    }
}

function setAuthTab(tab) {
    const showSignup = tab === "signup";
    document.getElementById("loginForm").classList.toggle("hidden", showSignup);
    document.getElementById("signupForm").classList.toggle("hidden", !showSignup);
    document.getElementById("loginTab").classList.toggle("active", !showSignup);
    document.getElementById("signupTab").classList.toggle("active", showSignup);
    document.getElementById("loginTab").setAttribute("aria-selected", String(!showSignup));
    document.getElementById("signupTab").setAttribute("aria-selected", String(showSignup));
    showMessage("", false);
}

async function handleSignup(event) {
    event.preventDefault();
    const artistName = document.getElementById("artistName").value.trim();
    const email = document.getElementById("signupEmail").value.trim().toLocaleLowerCase();
    const password = document.getElementById("signupPassword").value;
    const country = document.getElementById("artistCountry").value.trim();
    const state = document.getElementById("artistState").value.trim();
    const photo = document.getElementById("artistPhoto").files[0] || null;
    if (!artistName || password.length < 8) {
        showMessage("Enter an artist name and a password of at least 8 characters.", true);
        return;
    }
    if (photo && (!photo.type.startsWith("image/") || photo.size > MAX_PHOTO_SIZE)) {
        showMessage("Choose an image file smaller than 5 MB for your profile photo.", true);
        return;
    }
    try {
        if (await getByKey("artists", email)) {
            showMessage("An artist profile already exists for this email. Please log in.", true);
            return;
        }
        const salt = createSalt();
        const artist = {
            email,
            artistName,
            country,
            state,
            photo,
            paymentApproved: false,
            salt,
            passwordHash: await passwordDigest(password, salt)
        };
        await saveRecord("artists", artist);
        localStorage.setItem(SESSION_KEY, email);
        setActiveArtist(artist);
        event.target.reset();
        showMessage("Your artist profile is ready.", false);
    } catch (error) {
        showMessage(`Could not create your profile: ${error.message}`, true);
    }
}

async function handleLogin(event) {
    event.preventDefault();
    const email = document.getElementById("loginEmail").value.trim().toLocaleLowerCase();
    const password = document.getElementById("loginPassword").value;
    try {
        const artist = await getByKey("artists", email);
        if (!artist || await passwordDigest(password, artist.salt) !== artist.passwordHash) {
            showMessage("Email or password is incorrect.", true);
            return;
        }
        localStorage.setItem(SESSION_KEY, email);
        setActiveArtist(artist);
        event.target.reset();
        showMessage(`Welcome back, ${artist.artistName}.`, false);
    } catch (error) {
        showMessage(`Could not log in: ${error.message}`, true);
    }
}

function isAudioFile(file) {
    const extension = file.name.split(".").pop().toLocaleLowerCase();
    return ["mp3", "wav", "ogg"].includes(extension);
}

async function handleUpload(event) {
    event.preventDefault();
    if (!currentArtist) {
        showMessage("Log in with your artist profile before uploading.", true);
        return;
    }
    const title = document.getElementById("trackTitle").value.trim();
    const genre = document.getElementById("trackGenre").value.trim();
    const file = document.getElementById("trackFile").files[0];
    const aiGenerated = document.getElementById("aiGenerated").value === "yes";
    if (!file || !isAudioFile(file)) {
        showMessage("Choose an MP3, WAV, or OGG audio file.", true);
        return;
    }
    if (file.size > MAX_FILE_SIZE) {
        showMessage("The audio file is larger than the 25 MB limit.", true);
        return;
    }
    const submissionCount = allTracks.filter(track => track.artistEmail === currentArtist.email).length;
    if (submissionCount >= FREE_UPLOAD_LIMIT && !currentArtist.paymentApproved) {
        showMessage("Four free submissions have been used. Pay K20 and wait for admin approval before uploading again.", true);
        renderStats();
        return;
    }
    const submitButton = event.target.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    try {
        const track = {
            id: createTrackId(),
            title,
            genre,
            artistEmail: currentArtist.email,
            artistName: currentArtist.artistName,
            country: currentArtist.country,
            state: currentArtist.state,
            audio: file,
            fileName: file.name,
            aiGenerated,
            uploadedAt: new Date().toISOString(),
            publishAt: new Date(Date.now() + RELEASE_DELAY_MS).toISOString(),
            approved: true,
            plays: 0,
            downloads: 0,
            playEvents: [],
            downloadEvents: []
        };
        const updatedArtist = {
            ...currentArtist,
            paymentApproved: false
        };
        await saveTrackWithArtist(track, updatedArtist);
        currentArtist = updatedArtist;
        event.target.reset();
        await refreshTracks();
        showMessage("Song submitted. It will appear publicly in 24 hours.", false);
    } catch (error) {
        showMessage(`Could not upload your song: ${error.message}`, true);
    } finally {
        submitButton.disabled = false;
    }
}

async function restoreSession() {
    const email = localStorage.getItem(SESSION_KEY);
    if (!email) return;
    const artist = await getByKey("artists", email);
    if (artist) setActiveArtist(artist);
    else localStorage.removeItem(SESSION_KEY);
}

function setupEvents() {
    document.getElementById("loginTab").addEventListener("click", () => setAuthTab("login"));
    document.getElementById("signupTab").addEventListener("click", () => setAuthTab("signup"));
    document.getElementById("loginForm").addEventListener("submit", handleLogin);
    document.getElementById("signupForm").addEventListener("submit", handleSignup);
    document.getElementById("uploadForm").addEventListener("submit", handleUpload);
    document.getElementById("logoutButton").addEventListener("click", () => {
        localStorage.removeItem(SESSION_KEY);
        setActiveArtist(null);
        showMessage("You have logged out.", false);
    });
    elements.search.addEventListener("input", () => {
        renderPublicTracks();
        window.clearTimeout(searchTimer);
        const term = elements.search.value.trim().toLocaleLowerCase();
        searchTimer = window.setTimeout(() => recordSearch(term), 500);
    });
    document.getElementById("menuButton").addEventListener("click", () => {
        const button = document.getElementById("menuButton");
        const menu = document.getElementById("mainMenu");
        const isOpen = button.getAttribute("aria-expanded") === "true";
        button.setAttribute("aria-expanded", String(!isOpen));
        menu.classList.toggle("menu-open", !isOpen);
    });
    document.getElementById("mainMenu").addEventListener("click", event => {
        if (event.target.closest("a")) {
            document.getElementById("menuButton").setAttribute("aria-expanded", "false");
            document.getElementById("mainMenu").classList.remove("menu-open");
        }
    });
    document.querySelectorAll("[data-library-filter]").forEach(button => {
        button.addEventListener("click", () => {
            libraryFilter = button.dataset.libraryFilter;
            document.querySelectorAll("[data-library-filter]").forEach(tab =>
                tab.classList.toggle("active", tab === button)
            );
            renderPublicTracks();
        });
    });
    elements.songList.addEventListener("submit", handleCommentSubmit);
}

async function handleCommentSubmit(event) {
    if (!event.target.matches(".comment-form")) return;
    event.preventDefault();
    const form = event.target;
    const data = new FormData(form);
    const name = String(data.get("name") || "").trim();
    const text = String(data.get("comment") || "").trim();
    if (!name || !text) return;
    try {
        await saveRecord("comments", {
            id: createTrackId(),
            trackId: form.dataset.trackId,
            name,
            text,
            createdAt: new Date().toISOString()
        });
        await refreshTracks();
        showMessage("Comment added.", false);
    } catch (error) {
        showMessage(`Could not add comment: ${error.message}`, true);
    }
}

async function initialize() {
    setupEvents();
    try {
        database = await openDatabase();
        await restoreSession();
        await refreshTracks();
    } catch (error) {
        showMessage(`The music library could not start: ${error.message}`, true);
        elements.emptyLibrary.textContent = "The music library is unavailable in this browser.";
    }
}

initialize();
