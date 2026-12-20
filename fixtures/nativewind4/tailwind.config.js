const { hairlineWidth, platformSelect } = require("nativewind/theme");

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./app/**/*.{js,jsx,ts,tsx}"],
  presets: [require("nativewind/preset")],
  theme: {
    extend: {
      colors: {
        brand: "#1e3a8a",
        error: platformSelect({ ios: "red", android: "#b00020", default: "#dc2626" }),
      },
      borderRadius: { card: "14px" },
      borderWidth: { hairline: hairlineWidth() },
    },
  },
};
