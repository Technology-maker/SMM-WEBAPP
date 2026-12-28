import axios from "axios";
import Service from "../models/Service.js";
import Settings from "../models/Settings.js";
import worldOfSmmProvider from "../providers/worldOfSmmProvider.js";

const PRICE_TTL_MS = 60 * 1000;
const EXCHANGE_RATE_TTL_MS = 30 * 60 * 1000;
const FRANKFURTER_URL = "https://api.frankfurter.dev/v2/rate/USD/INR";

let pricesSyncedAt = 0;
let priceSyncInFlight = null;
let exchangeRateCache = null;

async function getUsdToInrRate() {
  if (exchangeRateCache && Date.now() - exchangeRateCache.fetchedAt < EXCHANGE_RATE_TTL_MS) {
    return exchangeRateCache.rate;
  }

  const { data } = await axios.get(FRANKFURTER_URL, { timeout: 10000 });
  const rate = Number(data?.rate);
  if (!Number.isFinite(rate) || rate <= 0) throw new Error("Could not load USD to INR exchange rate");

  exchangeRateCache = { rate, fetchedAt: Date.now(), date: data.date };
  return rate;
}

async function syncExistingPrices() {
  const [providerServices, settings, usdToInr] = await Promise.all([
    worldOfSmmProvider.getServices(),
    Settings.findOne().select("providerMarkupPercent").lean(),
    getUsdToInrRate()
  ]);
  if (!Array.isArray(providerServices)) throw new Error("WorldOfSMM returned an invalid services catalog");

  const providerRates = new Map();
  for (const service of providerServices) {
    const id = String(service?.service ?? "").trim();
    const rate = Number(service?.rate);
    if (id && Number.isFinite(rate) && rate >= 0) providerRates.set(id, rate);
  }

  const markupMultiplier = 1 + Number(settings?.providerMarkupPercent ?? 25) / 100;
  const existing = await Service.find({ providerName: "WorldOfSMM", isActive: true })
    .select("_id providerServiceId")
    .lean();
  const operations = [];

  for (const service of existing) {
    const providerRateUsd = providerRates.get(String(service.providerServiceId));
    if (providerRateUsd === undefined) continue;
    const rateInr = Number((providerRateUsd * usdToInr * markupMultiplier).toFixed(6));
    operations.push({
      updateOne: {
        filter: { _id: service._id },
        update: { $set: { rate: rateInr } }
      }
    });
  }

  if (!operations.length) throw new Error("No existing services matched the live WorldOfSMM catalog");
  await Service.bulkWrite(operations, { ordered: false });
}

export async function ensureWorldOfSmmPricesFresh() {
  if (Date.now() - pricesSyncedAt < PRICE_TTL_MS) return;
  if (priceSyncInFlight) return priceSyncInFlight;

  priceSyncInFlight = syncExistingPrices()
    .then(() => { pricesSyncedAt = Date.now(); })
    .finally(() => { priceSyncInFlight = null; });

  return priceSyncInFlight;
}
