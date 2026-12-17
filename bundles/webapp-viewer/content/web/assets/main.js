import { increment } from "./math.js";

const counter = document.getElementById("count");
const status = document.getElementById("status");
let count = 0;
document.getElementById("increment").addEventListener("click", () => {
  count = increment(count);
  counter.textContent = String(count);
});

try {
  const response = await fetch("./assets/data.json");
  if (!response.ok) throw new Error(`Local data failed: ${response.status}`);
  const data = await response.json();
  status.textContent = data.message;
} catch (error) {
  status.textContent = error.message;
}
