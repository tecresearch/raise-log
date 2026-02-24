// WebSocket connection
let socket = null;
let currentUser = null;
let mediaRecorder = null;
let audioContext = null;
let analyser = null;
let source = null;
let isVoiceActive = false;
let audioChunks = [];
let voiceStream = null;
let voicePlayer = null;
let audioQueue = [];

// DOM Elements
const terminalBody = document.getElementById('terminalBody');
const terminalInput = document.getElementById('terminalInput');
const prompt = document.getElementById('prompt');
const voiceStatus = document.getElementById('voiceStatus');
const voiceLevel = document.getElementById('voiceLevel');
const voicePlayerElement = document.getElementById('voicePlayer');

// Connect to WebSocket
function connectWebSocket() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/chat`;

    console.log('Connecting to:', wsUrl);
    socket = new WebSocket(wsUrl);

    socket.onopen = function() {
        console.log('WebSocket connected');
        addTerminalOutput('Connected to server. Use /name <username> to set your name', 'system');
        updateVoiceStatus('Ready', '#98fb98');
    };

    socket.onmessage = function(event) {
        if (event.data instanceof Blob) {
            // Handle binary voice data
            console.log('Received voice data, size:', event.data.size);
            handleVoiceData(event.data);
        } else {
            // Handle text messages
            try {
                const data = JSON.parse(event.data);
                console.log('Received JSON:', data.type);
                handleJsonMessage(data);
            } catch (e) {
                // Plain text message
                console.log('Received text:', event.data);
                addTerminalOutput(event.data, 'system');
            }
        }
    };

    socket.onclose = function() {
        console.log('WebSocket disconnected');
        addTerminalOutput('⚠️ Disconnected from server. Reconnecting...', 'system');
        updateVoiceStatus('Disconnected', '#ff4444');
        setTimeout(connectWebSocket, 3000);
    };

    socket.onerror = function(error) {
        console.error('WebSocket error:', error);
        addTerminalOutput('❌ Connection error', 'system');
        updateVoiceStatus('Error', '#ff4444');
    };
}

// Handle JSON messages from server
function handleJsonMessage(data) {
    switch(data.type) {
        case 'system':
            if (data.content === 'CLEAR_TERMINAL') {
                clearTerminal();
            } else {
                addTerminalOutput(data.content, 'system');
            }
            break;

        case 'welcome':
            currentUser = data.user;
            prompt.textContent = currentUser + '@terminal:~$';
            addTerminalOutput(data.content, 'system');
            break;

        case 'chat':
            addChatMessage(data.user, data.content);
            break;

        case 'private':
            addPrivateMessage(data.from, data.content);
            break;

        case 'join':
            addTerminalOutput(`✨ ${data.user} joined the chat`, 'system');
            break;

        case 'leave':
            addTerminalOutput(`👋 ${data.user} left the chat`, 'system');
            break;

        case 'userlist':
            addTerminalOutput(data.content, 'output');
            break;

        case 'voice-started':
            addTerminalOutput(`🎤 ${data.user} started voice streaming to ${data.target}`, 'system');
            break;

        case 'voice-stopped':
            addTerminalOutput(`⏹️ ${data.user} stopped voice streaming`, 'system');
            break;
    }
}

// Handle incoming voice data
async function handleVoiceData(blob) {
    try {
        const arrayBuffer = await blob.arrayBuffer();

        // Extract metadata (first part of the buffer)
        const metadataLength = 200; // Approximate metadata size
        const metadataBuffer = arrayBuffer.slice(0, metadataLength);
        const metadataString = new TextDecoder().decode(metadataBuffer);

        // Find JSON metadata
        const jsonStart = metadataString.indexOf('{');
        const jsonEnd = metadataString.lastIndexOf('}') + 1;

        if (jsonStart >= 0 && jsonEnd > jsonStart) {
            const jsonStr = metadataString.substring(jsonStart, jsonEnd);
            const metadata = JSON.parse(jsonStr);

            // Extract actual audio data (after metadata)
            const audioData = arrayBuffer.slice(jsonStr.length + 1);

            // Play the audio
            console.log(`Playing voice from ${metadata.from}`);
            playVoiceAudio(audioData, metadata);
        }
    } catch (e) {
        console.error('Error parsing voice metadata:', e);
    }
}

// Play received voice audio
function playVoiceAudio(audioData, metadata) {
    // Create audio context if not exists
    if (!audioContext) {
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
    }

    // Resume audio context if suspended (browser autoplay policy)
    if (audioContext.state === 'suspended') {
        audioContext.resume();
    }

    audioContext.decodeAudioData(audioData, function(buffer) {
        // Create source
        const source = audioContext.createBufferSource();
        source.buffer = buffer;

        // Create gain node for volume control
        const gainNode = audioContext.createGain();
        gainNode.gain.value = 1.0;

        // Connect: source -> gain -> destination
        source.connect(gainNode);
        gainNode.connect(audioContext.destination);

        // Play the audio
        source.start(0);

        // Show voice indicator
        if (metadata.from !== currentUser) {
            addTerminalOutput(`🔊 Voice from ${metadata.from}`, 'system');

            // Visualize audio
            visualizeAudio(buffer);
        }

        console.log(`Playing audio from ${metadata.from}, duration: ${buffer.duration.toFixed(2)}s`);

    }, function(error) {
        console.error('Error decoding audio:', error);
    });
}

// Visualize audio levels
function visualizeAudio(buffer) {
    if (!audioContext) return;

    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 256;

    const source = audioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(analyser);
    analyser.connect(audioContext.destination);

    const dataArray = new Uint8Array(analyser.frequencyBinCount);

    function updateLevel() {
        analyser.getByteFrequencyData(dataArray);
        const average = dataArray.reduce((a, b) => a + b) / dataArray.length;
        const level = (average / 255) * 100;

        // Update voice level indicator
        voiceLevel.innerHTML = `<div class="level-bar" style="width: ${Math.min(level, 100)}%"></div>`;

        if (source.buffer) {
            requestAnimationFrame(updateLevel);
        }
    }

    updateLevel();
}

// Initialize microphone for voice
async function initMicrophone() {
    try {
        console.log('Requesting microphone access...');
        voiceStream = await navigator.mediaDevices.getUserMedia({
            audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true
            }
        });

        console.log('Microphone access granted');

        // Create MediaRecorder with appropriate MIME type
        const options = { mimeType: 'audio/webm' };
        try {
            mediaRecorder = new MediaRecorder(voiceStream, options);
        } catch (e) {
            console.log('WebM not supported, using default');
            mediaRecorder = new MediaRecorder(voiceStream);
        }

        mediaRecorder.ondataavailable = function(event) {
            if (event.data.size > 0 && isVoiceActive) {
                console.log('Sending voice chunk, size:', event.data.size);

                // Send voice data in real-time
                if (socket && socket.readyState === WebSocket.OPEN) {
                    socket.send(event.data);
                }
            }
        };

        mediaRecorder.onstop = function() {
            console.log('MediaRecorder stopped');
        };

        mediaRecorder.onerror = function(error) {
            console.error('MediaRecorder error:', error);
        };

        // Setup audio visualization
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
        analyser = audioContext.createAnalyser();
        analyser.fftSize = 256;

        source = audioContext.createMediaStreamSource(voiceStream);
        source.connect(analyser);

        // Start visualization
        visualizeLiveAudio();

        updateVoiceStatus('Connected', '#98fb98');
        addTerminalOutput('🎤 Microphone ready. Use /voice <user> to start streaming', 'system');

        return true;

    } catch (err) {
        console.error('Microphone error:', err);
        updateVoiceStatus('Error: Cannot access microphone', '#ff4444');
        addTerminalOutput('❌ Cannot access microphone. Please check permissions.', 'system');
        return false;
    }
}

// Visualize live audio
function visualizeLiveAudio() {
    if (!analyser) return;

    const dataArray = new Uint8Array(analyser.frequencyBinCount);

    function updateLevel() {
        if (!isVoiceActive) {
            voiceLevel.innerHTML = '<div class="level-bar" style="width: 0%"></div>';
            requestAnimationFrame(updateLevel);
            return;
        }

        analyser.getByteFrequencyData(dataArray);
        const average = dataArray.reduce((a, b) => a + b) / dataArray.length;
        const level = (average / 255) * 100;

        // Update voice level indicator
        voiceLevel.innerHTML = `<div class="level-bar" style="width: ${Math.min(level, 100)}%"></div>`;

        requestAnimationFrame(updateLevel);
    }

    updateLevel();
}

// Start voice streaming
async function startVoice(target = null) {
    console.log('Starting voice, target:', target);

    if (!voiceStream) {
        const success = await initMicrophone();
        if (!success) return;
    }

    // Resume audio context if suspended
    if (audioContext && audioContext.state === 'suspended') {
        await audioContext.resume();
    }

    if (!isVoiceActive) {
        audioChunks = [];

        // Start recording
        mediaRecorder.start(100); // Send every 100ms for real-time
        isVoiceActive = true;

        console.log('MediaRecorder started');

        // Notify server
        const message = {
            type: 'voice-start',
            target: target
        };
        socket.send(JSON.stringify(message));

        updateVoiceStatus(`Streaming to ${target || 'everyone'}`, '#ff9800');
        addTerminalOutput(`🎤 Voice streaming started (${target ? 'private to ' + target : 'public'})`, 'system');
    }
}

// Stop voice streaming
function stopVoice() {
    console.log('Stopping voice');

    if (mediaRecorder && isVoiceActive) {
        mediaRecorder.stop();
        isVoiceActive = false;

        console.log('MediaRecorder stopped');

        // Notify server
        const message = {
            type: 'voice-stop'
        };
        socket.send(JSON.stringify(message));

        updateVoiceStatus('Connected', '#98fb98');
        addTerminalOutput('⏹️ Voice streaming stopped', 'system');

        // Clear visualizer
        voiceLevel.innerHTML = '<div class="level-bar" style="width: 0%"></div>';
    }
}

// Update voice status bar
function updateVoiceStatus(text, color) {
    const indicator = voiceStatus.querySelector('.status-indicator');
    const statusText = voiceStatus.querySelector('.status-text');

    indicator.style.color = color;
    statusText.textContent = `Voice: ${text}`;

    if (color === '#ff9800') {
        indicator.style.animation = 'pulse 1s infinite';
    } else {
        indicator.style.animation = 'none';
    }
}

// Add output to terminal
function addTerminalOutput(text, type = 'output') {
    const line = document.createElement('div');
    line.className = 'terminal-line';

    const promptSpan = document.createElement('span');
    promptSpan.className = 'prompt';
    promptSpan.textContent = type === 'system' ? '#' : '$';

    const outputSpan = document.createElement('span');
    outputSpan.className = type === 'system' ? 'system-message' : 'output';
    outputSpan.innerHTML = text.replace(/\n/g, '<br>');

    line.appendChild(promptSpan);
    line.appendChild(outputSpan);

    terminalBody.appendChild(line);
    terminalBody.scrollTop = terminalBody.scrollHeight;
}

// Add chat message
function addChatMessage(user, message) {
    const line = document.createElement('div');
    line.className = 'terminal-line chat-message';

    const promptSpan = document.createElement('span');
    promptSpan.className = 'prompt';
    promptSpan.textContent = '>';

    const contentSpan = document.createElement('span');
    contentSpan.className = 'output';
    contentSpan.innerHTML = `<span class="chat-user">${user}</span>: <span class="chat-text">${message}</span>`;

    line.appendChild(promptSpan);
    line.appendChild(contentSpan);

    terminalBody.appendChild(line);
    terminalBody.scrollTop = terminalBody.scrollHeight;
}

// Add private message
function addPrivateMessage(user, message) {
    const line = document.createElement('div');
    line.className = 'terminal-line chat-message private-message';

    const promptSpan = document.createElement('span');
    promptSpan.className = 'prompt';
    promptSpan.textContent = '🔒';

    const contentSpan = document.createElement('span');
    contentSpan.className = 'output';
    contentSpan.innerHTML = `<span class="chat-user">${user}</span> (private): <span class="chat-text">${message}</span>`;

    line.appendChild(promptSpan);
    line.appendChild(contentSpan);

    terminalBody.appendChild(line);
    terminalBody.scrollTop = terminalBody.scrollHeight;
}

// Clear terminal
function clearTerminal() {
    terminalBody.innerHTML = '';
    addTerminalOutput('Terminal cleared', 'system');
    addTerminalOutput(`Welcome back, ${currentUser || 'guest'}`, 'system');
}

// Handle input commands
function handleCommand(input) {
    const parts = input.split(' ');
    const cmd = parts[0].toLowerCase();

    // Add command to terminal
    const line = document.createElement('div');
    line.className = 'terminal-line';
    line.innerHTML = `<span class="prompt">${prompt.textContent}</span> <span class="command">${input}</span>`;
    terminalBody.appendChild(line);

    // Process commands
    if (input.startsWith('/')) {
        switch(cmd) {
            case '/voice':
                if (parts.length > 1) {
                    if (parts[1] === 'stop') {
                        stopVoice();
                    } else {
                        startVoice(parts[1]);
                    }
                } else {
                    addTerminalOutput('Usage: /voice <username|stop>', 'system');
                }
                break;

            default:
                // Send command to server
                if (socket && socket.readyState === WebSocket.OPEN) {
                    socket.send(input);
                }
        }
    } else {
        // Regular message
        if (socket && socket.readyState === WebSocket.OPEN) {
            socket.send(input);
            addChatMessage('You', input);
        } else {
            addTerminalOutput('Not connected to server', 'system');
        }
    }
}

// Handle input
terminalInput.addEventListener('keypress', function(e) {
    if (e.key === 'Enter') {
        const input = this.value.trim();
        if (input) {
            handleCommand(input);
            this.value = '';
        }
    }
});

// Auto-focus input
terminalInput.focus();

// Prevent losing focus
document.addEventListener('click', function() {
    terminalInput.focus();
});

// Initialize
window.onload = function() {
    console.log('Terminal Chat v1.0 initializing...');
    connectWebSocket();

    addTerminalOutput('╔════════════════════════════════════╗', 'output');
    addTerminalOutput('║     TERMINAL CHAT v1.0            ║', 'output');
    addTerminalOutput('║     Voice-Enabled Terminal Chat   ║', 'output');
    addTerminalOutput('╚════════════════════════════════════╝', 'output');
    addTerminalOutput('Type /help for available commands', 'system');

    // Check microphone permissions on load
    navigator.mediaDevices.getUserMedia({ audio: true })
        .then((stream) => {
            // Stop the stream immediately, just checking permissions
            stream.getTracks().forEach(track => track.stop());
            updateVoiceStatus('Ready', '#98fb98');
            console.log('Microphone permission granted');
        })
        .catch((err) => {
            console.error('Microphone permission denied:', err);
            updateVoiceStatus('Microphone blocked', '#ff4444');
        });
};

// Cleanup on unload
window.onbeforeunload = function() {
    if (voiceStream) {
        voiceStream.getTracks().forEach(track => track.stop());
    }
    if (socket) {
        socket.close();
    }
};

// Add click handler for voice level to test
voiceLevel.addEventListener('click', function() {
    if (!isVoiceActive) {
        startVoice();
    } else {
        stopVoice();
    }
});