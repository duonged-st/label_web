import colors from 'tailwindcss/colors'
import plugin from 'tailwindcss/plugin'

// Map UI utilities by role, so white text, solid button fills, and image
// backgrounds keep their colors while white panels become dark surfaces.
const darkTokens = {}
function channels(hex) {
  const digits = hex.slice(1)
  const full = digits.length === 3 ? digits.replace(/./g, digit => digit + digit) : digits
  return full.match(/../g).map(pair => parseInt(pair, 16)).join(' ')
}
function token(name, light, dark) {
  darkTokens['--ui-' + name] = channels(dark)
  return 'rgb(var(--ui-' + name + ', ' + channels(light) + ') / <alpha-value>)'
}

const backgroundColor = { white: token('surface', colors.white, colors.gray[900]) }
const borderColor = {}
const textColor = {}
for (const name of ['gray', 'slate', 'blue', 'green', 'emerald', 'amber', 'orange', 'red', 'rose', 'purple', 'violet']) {
  const palette = colors[name]
  const neutral = name === 'gray' || name === 'slate'
  function shades(role, mapping) {
    return Object.fromEntries(Object.entries(mapping).map(([from, to]) => [
      from, token(role + '-' + name + '-' + from, palette[from], palette[to])
    ]))
  }
  backgroundColor[name] = shades('surface', neutral
    ? { 50: 950, 100: 800, 200: 700, 300: 600 }
    : { 50: 950, 100: 900, 200: 800 })
  borderColor[name] = shades('line', neutral
    ? { 100: 800, 200: 700, 300: 600 }
    : { 100: 900, 200: 800, 300: 700 })
  textColor[name] = shades('ink', neutral
    ? { 500: 400, 600: 300, 700: 200, 800: 100, 900: 50 }
    : { 500: 400, 600: 300, 700: 300, 800: 200, 900: 100 })
}

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'selector',
  theme: {
    extend: {
      backgroundColor,
      textColor,
      borderColor: { ...borderColor, DEFAULT: borderColor.gray[200] },
      divideColor: borderColor,
    },
  },
  plugins: [
    plugin(({ addBase }) => addBase({ 'html.dark': darkTokens })),
  ],
}
