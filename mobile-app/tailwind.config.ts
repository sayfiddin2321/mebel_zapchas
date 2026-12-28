import type { Config } from "tailwindcss";

const brand = {
  50: "#EFFAF8", 100: "#D5F2EE", 200: "#AEE4DE", 300: "#79CFC7", 400: "#3FB1A8", 500: "#1D958D", 600: "#0F766E", 700: "#0E5F5B", 800: "#104B4A",
  900: "#113A40", 950: "#0A2429",
};

export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      fontFamily: { sans: ["Inter Variable", "system-ui", "sans-serif"] },
      // Do'kon peshtaxtasida, qo'l uzoqligida o'qiladigan o'lchamlar
      fontSize: { xs: ["13px", "18px"], sm: ["15px", "21px"], base: ["16.5px", "24px"] },
      // "blue" asosiy brend rangi sifatida ishlatiladi
      colors: { brand, blue: brand },
      boxShadow: {
        sm: "0 1px 2px rgba(17,58,64,.05), 0 4px 14px rgba(17,58,64,.05)",
        lift: "0 10px 30px rgba(17,58,64,.18)",
      },
    },
  },
  plugins: [],
} satisfies Config;
