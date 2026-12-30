import { useState } from "react";

const categories = [
  [
    "😀",
    "😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 ☺️ 😚 😙 🥲 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🫢 🫣 🤫 🤔 🫡 🤐 🤨 😐 😑 😶 🫥 😏 😒 🙄 😬 😮‍💨 🤥 🫨 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤧 🥵 🥶 🥴 😵 🤯 🤠 🥳 🥸 😎 🤓 🧐 😕 🫤 😟 🙁 😮 😯 😲 😳 🥺 🥹 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👻 🤖 🫠",
  ],
  ["👍", "👋 🤚 ✋ 🖖 🫱 🫲 🫶 🤌 🤏 ✌️ 🤞 🫰 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 🫵 👍 👍🏻 👍🏼 👍🏽 👍🏾 👍🏿 👎 ✊ 👊 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 ✍️ 💪 👀 👁️ 🧠 🧑‍💻 👩‍💻 👨‍💻 🤷 🤦 🙋 🧑‍🚀 🥷 🧑‍🎨"],
  ["❤️", "❤️ 🧡 💛 💚 🩵 💙 💜 🩷 🤎 🖤 🩶 🤍 💔 ❤️‍🔥 ❤️‍🩹 ❣️ 💕 💞 💓 💗 💖 💝 💘 💟 💋 💯 💢 💥 💫 💦 💨 💬 💭 💤 ✨ ⭐ 🌟 🔥 ⚡ 🌈 🎉 🎊 🥇 🏆 🎁 🎈 🪄 🎯"],
  [
    "🐱",
    "🐶 🐱 😸 😹 😻 😼 😽 🙀 😿 😾 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🙈 🙉 🙊 🐣 🐥 🐧 🐦 🦉 🦄 🐝 🦋 🐢 🐳 🐬 🦖 🐾 🌵 🌲 🌴 🌱 🌿 ☘️ 🍀 🍁 🌻 🌷 🌹 🌸 🌼 🌍 🌞 🌝 🌙 ☀️ ⛅ 🌧️ ❄️ ⛄",
  ],
  ["☕", "🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🫐 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🥑 🥕 🌽 🥐 🍞 🧀 🍳 🥞 🍔 🍟 🍕 🌭 🌮 🍜 🍣 🍱 🍤 🍦 🍩 🍪 🎂 🍰 🧁 🍫 🍬 🍿 🍯 🍼 ☕ 🫖 🍵 🧋 🥤 🥂 🧃 🧊"],
  ["🚀", "🚀 🛸 🛰️ ✈️ 🚁 🛶 ⛵ 🚢 🚗 🚕 🚌 🚑 🚒 🚲 🛴 🚄 🏠 🏢 🏗️ 🏝️ 🗺️ 🧭 🏕️ ⛱️ ⛷️ 🏂 🏊 🚴 ⚽ 🏀 🏈 ⚾ 🎾 🏐 🏓 🏸 🎱 ♟️ 🎲 🎮 🕹️ 🎨 🎭 🎬 🎤 🎧 🎸 🎹 🎷 🥁 🎵 🎶 📸"],
  ["💻", "💻 🖥️ 📱 📞 ⌚ ⏳ ⏰ 📡 💡 🔋 🔌 🛠️ ⚙️ 🧰 🧲 🔎 🔒 🔓 🔑 🛡️ 🧪 🔬 📚 📖 📝 📎 📌 📍 ✏️ 📁 📂 🗂️ 📄 📊 📈 📉 📅 📆 ✉️ 📩 📤 📥 📦 💼 💰 💳 🧾 📣 🔔 🔕 📢 🎙️"],
  ["✅", "✅ ☑️ ✔️ ❌ ❎ ⭕ 🚫 ⚠️ ⛔ 🛑 🚧 🟢 🟡 🔴 🟠 🔵 🟣 ⚪ ⚫ ❓ ❗ ‼️ ⁉️ ➕ ➖ ➗ ✖️ 🔁 🔄 🔃 ⏩ ⏪ ▶️ ⏸️ ⏹️ ➡️ ⬅️ ⬆️ ⬇️ ↗️ ↘️ 🔝 🆗 🆕 🆒 🆘 ♻️ ♾️ 🏁 🚩"],
] as const;
export default function EmojiLibrary({ insert }: { insert: (value: string) => void }) {
  const [index, pick] = useState(0);
  return (
    <>
      <div className="my-2 grid grid-cols-8 border-y border-border py-1">
        {categories.map(([title], i) => (
          <button key={title} type="button" aria-pressed={i === index} className="rounded-md py-1 text-lg hover:bg-accent aria-pressed:bg-brand/20" onClick={() => pick(i)}>
            {title}
          </button>
        ))}
      </div>
      <div key={index} className="grid max-h-[min(10.5rem,25vh)] grid-cols-8 overflow-y-auto overscroll-contain text-xl">
        {categories[index]![1].split(" ").map((icon) => (
          <button type="button" key={icon} className="aspect-square rounded-lg hover:bg-accent focus-visible:ring-1" onClick={() => insert(icon)}>
            {icon}
          </button>
        ))}
      </div>
    </>
  );
}
