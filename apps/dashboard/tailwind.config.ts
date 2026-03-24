import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: "#0f0f0f",
        panel: "#151515",
        panel2: "#1b1b1b",
        accent: "#00ff88",
        accent2: "#12b981",
        text: "#e5e5e5",
        muted: "#9ca3af",
        warn: "#ffb020",
        danger: "#ff5f5f",
      },
    },
  },
  plugins: [],
};

export default config;
