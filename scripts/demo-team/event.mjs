/* global fetch */
// External events for the local demo. Atlas has no tool for either of these.
const event = process.argv[2];
if (!["correction", "payment"].includes(event)) throw Error("Ожидается correction или payment");
const origin = "http://127.0.0.1:" + Number(process.env.PORT || 15881);
const result = await fetch(origin + "/" + event, {
  method: "POST",
  headers: { Origin: origin, "x-sever": "local" },
  redirect: "error",
});
if (result.status === 409) throw Error(event === "correction" ? "Сначала отправьте акт через Атласа" : "Сначала проведите приход в учебной 1С");
if (!result.ok) throw Error("Ошибка эмулятора " + result.status);
console.log(event === "correction" ? "Брокер прислал исправленную накладную" : "В выписке появилась доплата 50 000 ₽");
