/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./src/**/*.html"],
  theme: {
    extend: {
      colors: { brand: "#1e3a8a" },
      borderRadius: { card: "14px" },
      fontFamily: { display: ["Brand Sans", "system-ui", "sans-serif"] },
    },
  },
  plugins: [
    ({ addComponents }) => addComponents({ ".card": { borderRadius: "12px", background: "#fff" } }),
  ],
};
