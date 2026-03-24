import { useState } from "react";
import { KeyboardAvoidingView, Platform, Text, TextInput, View, FlatList, TouchableOpacity } from "react-native";
import { useHelixClaw, useChat } from "@helixclaw/client";

export default function HelixClawScreen() {
  const client = useHelixClaw({ url: "http://localhost:3000", token: "helixclaw" });
  const { messages, isStreaming, send, abort } = useChat(client);
  const [input, setInput] = useState("");

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: "#0f0f0f", paddingTop: 48 }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <View style={{ flex: 1, paddingHorizontal: 16 }}>
        <Text style={{ color: "#fff", fontSize: 20, marginBottom: 12 }}>HelixClaw</Text>
        <FlatList
          data={messages}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => (
            <View
              style={{
                alignSelf: item.role === "user" ? "flex-end" : "flex-start",
                backgroundColor: item.role === "user" ? "#1f2937" : "#0b2f1f",
                padding: 10,
                borderRadius: 10,
                marginBottom: 8,
                maxWidth: "85%",
              }}
            >
              <Text style={{ color: "#e5e7eb" }}>{item.content}</Text>
            </View>
          )}
        />
        {isStreaming ? (
          <Text style={{ color: "#00ff88", marginBottom: 8 }}>HelixClaw is thinking...</Text>
        ) : null}
      </View>
      <View style={{ flexDirection: "row", padding: 12, gap: 8 }}>
        <TextInput
          value={input}
          onChangeText={setInput}
          placeholder="Message"
          placeholderTextColor="#6b7280"
          style={{
            flex: 1,
            backgroundColor: "#111",
            color: "#fff",
            padding: 10,
            borderRadius: 8,
          }}
        />
        <TouchableOpacity
          style={{ backgroundColor: "#00ff88", padding: 10, borderRadius: 8 }}
          onPress={() => send(input).then(() => setInput(""))}
        >
          <Text style={{ color: "#0b0b0b" }}>Send</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={{ backgroundColor: "#ef4444", padding: 10, borderRadius: 8 }}
          onPress={abort}
        >
          <Text style={{ color: "#fff" }}>Abort</Text>
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  );
}
