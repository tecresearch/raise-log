package com.websocket.handler;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.*;
import org.springframework.web.socket.handler.TextWebSocketHandler;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

@Component
public class ChatHandler extends TextWebSocketHandler {

    private final Map<String, WebSocketSession> users = new ConcurrentHashMap<>();
    private final Map<String, String> sessionUserMap = new ConcurrentHashMap<>();
    private final Map<String, Boolean> voiceActiveMap = new ConcurrentHashMap<>();
    private final ObjectMapper objectMapper = new ObjectMapper();

    @Override
    public void afterConnectionEstablished(WebSocketSession session) throws Exception {
        System.out.println("[SERVER] New connection: " + session.getId());

        ObjectNode welcomeMsg = objectMapper.createObjectNode();
        welcomeMsg.put("type", "system");
        welcomeMsg.put("content", "Welcome to TerminalChat! Use /name <username> to set your name");
        welcomeMsg.put("timestamp", System.currentTimeMillis());

        session.sendMessage(new TextMessage(objectMapper.writeValueAsString(welcomeMsg)));
    }

    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage message) throws Exception {
        String payload = message.getPayload().trim();
        String sessionId = session.getId();

        // Check if it's JSON (for voice commands)
        if (payload.startsWith("{")) {
            handleJsonMessage(session, payload);
            return;
        }

        // Handle username setting
        if (payload.startsWith("/name ")) {
            handleUsernameSetting(session, payload);
            return;
        }

        // Check if user is registered
        String username = sessionUserMap.get(sessionId);
        if (username == null) {
            sendSystemMessage(session, "Please set username first: /name <yourname>");
            return;
        }

        // Handle commands
        if (payload.startsWith("/pm ")) {
            handlePrivateMessage(session, username, payload);
        } else if (payload.equals("/users")) {
            sendUserList(session);
        } else if (payload.equals("/help")) {
            sendHelp(session);
        } else if (payload.equals("/clear")) {
            sendSystemMessage(session, "CLEAR_TERMINAL");
        } else if (payload.startsWith("/voice")) {
            handleVoiceCommand(session, username, payload);
        } else {
            // Broadcast regular message
            broadcastMessage(username + ": " + payload, username);
        }
    }

    @Override
    protected void handleBinaryMessage(WebSocketSession session, BinaryMessage message) {
        String username = sessionUserMap.get(session.getId());
        if (username == null) return;

        try {
            ByteBuffer buffer = message.getPayload();
            byte[] audioData = new byte[buffer.remaining()];
            buffer.get(audioData);

            // Get target from session attributes
            String targetUser = (String) session.getAttributes().get("voiceTarget");

            // Create voice packet with metadata
            ObjectNode voicePacket = objectMapper.createObjectNode();
            voicePacket.put("type", "voice-data");
            voicePacket.put("from", username);
            voicePacket.put("target", targetUser != null ? targetUser : "all");
            voicePacket.put("timestamp", System.currentTimeMillis());

            byte[] metadata = objectMapper.writeValueAsBytes(voicePacket);
            ByteBuffer combined = ByteBuffer.allocate(metadata.length + audioData.length);
            combined.put(metadata);
            combined.put(audioData);
            combined.flip();

            // Send to target
            if (targetUser != null && !targetUser.isEmpty()) {
                // Private voice
                WebSocketSession targetSession = users.get(targetUser);
                if (targetSession != null && targetSession.isOpen()) {
                    targetSession.sendMessage(new BinaryMessage(combined));
                }
            } else {
                // Broadcast voice to all
                for (Map.Entry<String, WebSocketSession> entry : users.entrySet()) {
                    if (!entry.getKey().equals(username) && entry.getValue().isOpen()) {
                        try {
                            entry.getValue().sendMessage(new BinaryMessage(combined.duplicate()));
                        } catch (IOException e) {
                            System.err.println("Failed to send voice to " + entry.getKey() + ": " + e.getMessage());
                        }
                    }
                }
            }
        } catch (Exception e) {
            System.err.println("Error handling binary message: " + e.getMessage());
            e.printStackTrace();
        }
    }

    private void handleJsonMessage(WebSocketSession session, String payload) throws IOException {
        JsonNode json = objectMapper.readTree(payload);
        String type = json.get("type").asText();

        switch (type) {
            case "voice-start":
                String username = sessionUserMap.get(session.getId());
                String target = json.has("target") ? json.get("target").asText() : null;
                session.getAttributes().put("voiceTarget", target);
                voiceActiveMap.put(username, true);

                ObjectNode startMsg = objectMapper.createObjectNode();
                startMsg.put("type", "voice-started");
                startMsg.put("user", username);
                startMsg.put("target", target != null ? target : "everyone");
                startMsg.put("timestamp", System.currentTimeMillis());

                broadcastJson(startMsg, username);
                break;

            case "voice-stop":
                username = sessionUserMap.get(session.getId());
                session.getAttributes().remove("voiceTarget");
                voiceActiveMap.remove(username);

                ObjectNode stopMsg = objectMapper.createObjectNode();
                stopMsg.put("type", "voice-stopped");
                stopMsg.put("user", username);
                stopMsg.put("timestamp", System.currentTimeMillis());

                broadcastJson(stopMsg, username);
                break;
        }
    }

    private void handleUsernameSetting(WebSocketSession session, String payload) throws IOException {
        String username = payload.substring(6).trim();
        String sessionId = session.getId();

        if (username.isEmpty() || username.length() < 3) {
            sendSystemMessage(session, "Username must be at least 3 characters");
            return;
        }

        if (users.containsKey(username)) {
            sendSystemMessage(session, "Username already taken");
            return;
        }

        users.put(username, session);
        sessionUserMap.put(sessionId, username);

        ObjectNode welcomeMsg = objectMapper.createObjectNode();
        welcomeMsg.put("type", "welcome");
        welcomeMsg.put("user", username);
        welcomeMsg.put("content", "Welcome " + username + "! Type /help for commands");
        welcomeMsg.put("timestamp", System.currentTimeMillis());

        session.sendMessage(new TextMessage(objectMapper.writeValueAsString(welcomeMsg)));

        // Notify others
        ObjectNode joinMsg = objectMapper.createObjectNode();
        joinMsg.put("type", "join");
        joinMsg.put("user", username);
        joinMsg.put("content", username + " joined the chat");
        joinMsg.put("timestamp", System.currentTimeMillis());

        broadcastJson(joinMsg, username);
    }

    private void handlePrivateMessage(WebSocketSession session, String from, String payload) throws IOException {
        String[] parts = payload.split(" ", 3);
        if (parts.length < 3) {
            sendSystemMessage(session, "Usage: /pm <username> <message>");
            return;
        }

        String to = parts[1];
        String msg = parts[2];

        WebSocketSession targetSession = users.get(to);
        if (targetSession != null && targetSession.isOpen()) {
            ObjectNode pmMsg = objectMapper.createObjectNode();
            pmMsg.put("type", "private");
            pmMsg.put("from", from);
            pmMsg.put("to", to);
            pmMsg.put("content", msg);
            pmMsg.put("timestamp", System.currentTimeMillis());

            targetSession.sendMessage(new TextMessage(objectMapper.writeValueAsString(pmMsg)));
            session.sendMessage(new TextMessage(objectMapper.writeValueAsString(pmMsg)));
        } else {
            sendSystemMessage(session, "User " + to + " not found");
        }
    }

    private void handleVoiceCommand(WebSocketSession session, String username, String payload) throws IOException {
        String[] parts = payload.split(" ");
        if (parts.length >= 2) {
            String target = parts[1];
            if (target.equals("stop")) {
                session.getAttributes().remove("voiceTarget");
                voiceActiveMap.remove(username);
                sendSystemMessage(session, "Voice streaming stopped");
            } else {
                session.getAttributes().put("voiceTarget", target);
                sendSystemMessage(session, "Now streaming voice to: " + target);
            }
        } else {
            sendSystemMessage(session, "Usage: /voice <username|stop>");
        }
    }

    private void sendUserList(WebSocketSession session) throws IOException {
        ObjectNode listMsg = objectMapper.createObjectNode();
        listMsg.put("type", "userlist");

        StringBuilder userList = new StringBuilder("\n=== Online Users ===\n");
        for (String user : users.keySet()) {
            userList.append("• ").append(user);
            if (voiceActiveMap.containsKey(user)) {
                userList.append(" [VOICE ACTIVE]");
            }
            userList.append("\n");
        }
        userList.append("===================");

        listMsg.put("content", userList.toString());
        listMsg.put("timestamp", System.currentTimeMillis());

        session.sendMessage(new TextMessage(objectMapper.writeValueAsString(listMsg)));
    }

    private void sendHelp(WebSocketSession session) throws IOException {
        String help = "\n" +
                "╔════════════════════════════════════╗\n" +
                "║        TERMINAL CHAT COMMANDS      ║\n" +
                "╠════════════════════════════════════╣\n" +
                "║ /name <user>  - Set your username  ║\n" +
                "║ /pm <user> <msg> - Private message ║\n" +
                "║ /users        - List online users  ║\n" +
                "║ /voice <user> - Voice to user      ║\n" +
                "║ /voice stop   - Stop voice         ║\n" +
                "║ /clear        - Clear terminal     ║\n" +
                "║ /help         - Show this help     ║\n" +
                "║ Just type to broadcast to everyone ║\n" +
                "╚════════════════════════════════════╝\n";

        sendSystemMessage(session, help);
    }

    private void broadcastMessage(String message, String sender) throws IOException {
        ObjectNode msg = objectMapper.createObjectNode();
        msg.put("type", "chat");
        msg.put("user", sender);
        msg.put("content", message);
        msg.put("timestamp", System.currentTimeMillis());

        broadcastJson(msg, sender);
    }

    private void broadcastJson(ObjectNode message, String excludeUser) {
        for (Map.Entry<String, WebSocketSession> entry : users.entrySet()) {
            if (!entry.getKey().equals(excludeUser) && entry.getValue().isOpen()) {
                try {
                    entry.getValue().sendMessage(new TextMessage(objectMapper.writeValueAsString(message)));
                } catch (IOException e) {
                    System.err.println("Failed to broadcast to " + entry.getKey() + ": " + e.getMessage());
                }
            }
        }
    }

    private void sendSystemMessage(WebSocketSession session, String content) throws IOException {
        ObjectNode msg = objectMapper.createObjectNode();
        msg.put("type", "system");
        msg.put("content", content);
        msg.put("timestamp", System.currentTimeMillis());

        session.sendMessage(new TextMessage(objectMapper.writeValueAsString(msg)));
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) throws Exception {
        String username = sessionUserMap.remove(session.getId());
        if (username != null) {
            users.remove(username);
            voiceActiveMap.remove(username);

            ObjectNode leaveMsg = objectMapper.createObjectNode();
            leaveMsg.put("type", "leave");
            leaveMsg.put("user", username);
            leaveMsg.put("content", username + " left the chat");
            leaveMsg.put("timestamp", System.currentTimeMillis());

            broadcastJson(leaveMsg, username);
        }
    }

    @Override
    public void handleTransportError(WebSocketSession session, Throwable exception) throws Exception {
        System.err.println("Transport error for session " + session.getId() + ": " + exception.getMessage());
        exception.printStackTrace();
        session.close(CloseStatus.SERVER_ERROR);
    }
}