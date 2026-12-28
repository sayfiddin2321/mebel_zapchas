import type { Config } from "tailwindcss";

export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Inter", "system-ui", "-apple-system", "sans-serif"],
      },
      colors: {
        ink: "#0B1220",
        accent: "#2563EB",
        mint: "#059669",
        amberx: "#D97706",
      },
    },
  },
  plugins: [],
} satisfies Config;
