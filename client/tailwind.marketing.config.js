/** @type {import('tailwindcss').Config} */
// Tailwind setup for the owner's marketing dashboard only (src/marketing/marketing.css
// points here with @config). The factory app keeps tailwind.config.js.
//
// Colours: navy = PHE brand #000072 (primary), accent = PHE red #e60000 (only for
// what needs the owner). "brand" is an alias of navy. Text uses Tailwind's slate.
const navy = {
  DEFAULT: '#000072',
  50: '#eef0fb',
  100: '#dfe2f7',
  200: '#c3c8f0',
  300: '#9aa1e3',
  400: '#6a72d0',
  500: '#3f47b8',
  600: '#1f269a',
  700: '#0d1384',
  800: '#000072',
  900: '#00004f',
};
const accent = {
  DEFAULT: '#e60000',
  50: '#fff1f1',
  100: '#ffdfdf',
  200: '#ffc4c4',
  300: '#ff9b9b',
  400: '#ff5c5c',
  500: '#f52a2a',
  600: '#e60000',
  700: '#c00000',
  800: '#9e0303',
  900: '#830a0a',
};

export default {
  content: {
    relative: true,
    files: ['./marketing.html', './src/marketing/**/*.{js,jsx}'],
  },
  theme: {
    extend: {
      colors: { navy, accent, brand: navy },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
      },
      maxWidth: { page: '80rem' },
    },
  },
  plugins: [],
};
