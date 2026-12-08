import { apiFetch } from "./api.js";

const BINALBAGAN_BOUNDS = {
  minLat: 10.095,
  maxLat: 10.255,
  minLng: 122.820,
  maxLng: 123.110
};

const BINALBAGAN_PLACES = [
  {
    id: "bin-poblacion",
    name: "Brgy. Poblacion (Town Center)",
    barangay: "Brgy. Poblacion",
    address: "Rizal St., Brgy. Poblacion, Binalbagan",
    category: "Barangay",
    lat: 10.1935,
    lng: 122.8586,
    keywords: "poblacion town center proper rizal street binalbagan"
  },
  {
    id: "bin-san-pedro",
    name: "Brgy. San Pedro",
    barangay: "Brgy. San Pedro",
    address: "Brgy. San Pedro, Binalbagan",
    category: "Barangay",
    lat: 10.195395,
    lng: 122.857423,
    keywords: "san pedro poblacion binalbagan"
  },
  {
    id: "bin-canmoros",
    name: "Brgy. Canmoros",
    barangay: "Brgy. Canmoros",
    address: "Brgy. Canmoros, Binalbagan",
    category: "Barangay",
    lat: 10.20668,
    lng: 122.845274,
    keywords: "canmoros poblacion binalbagan"
  },
  {
    id: "bin-marina",
    name: "Brgy. Marina",
    barangay: "Brgy. Marina",
    address: "Brgy. Marina, Binalbagan",
    category: "Barangay",
    lat: 10.219047,
    lng: 122.867146,
    keywords: "marina poblacion binalbagan"
  },
  {
    id: "bin-paglaum",
    name: "Brgy. Paglaum",
    barangay: "Brgy. Paglaum",
    address: "Brgy. Paglaum, Binalbagan",
    category: "Barangay",
    lat: 10.190074,
    lng: 122.867014,
    keywords: "paglaum poblacion binalbagan"
  },
  {
    id: "bin-progreso",
    name: "Brgy. Progreso",
    barangay: "Brgy. Progreso",
    address: "Brgy. Progreso, Binalbagan",
    category: "Barangay",
    lat: 10.199089,
    lng: 122.863456,
    keywords: "progreso poblacion binalbagan"
  },
  {
    id: "bin-san-juan",
    name: "Brgy. San Juan",
    barangay: "Brgy. San Juan",
    address: "Brgy. San Juan, Binalbagan",
    category: "Barangay",
    lat: 10.236781,
    lng: 122.849523,
    keywords: "san juan pilar binalbagan"
  },
  {
    id: "bin-san-teodoro",
    name: "Brgy. San Teodoro",
    barangay: "Brgy. San Teodoro",
    address: "Brgy. San Teodoro, Binalbagan",
    category: "Barangay",
    lat: 10.197126,
    lng: 122.86683,
    keywords: "san teodoro poblacion binalbagan"
  },
  {
    id: "bin-santo-rosario",
    name: "Brgy. Santo Rosario",
    barangay: "Brgy. Santo Rosario",
    address: "Brgy. Santo Rosario, Binalbagan",
    category: "Barangay",
    lat: 10.190613,
    lng: 122.860076,
    keywords: "santo rosario sto rosario poblacion binalbagan"
  },
  {
    id: "bin-enclaro",
    name: "Brgy. Enclaro",
    barangay: "Brgy. Enclaro",
    address: "Brgy. Enclaro, Binalbagan",
    category: "Barangay",
    lat: 10.176861,
    lng: 122.858419,
    keywords: "enclaro aguisan south binalbagan crossing pag asa"
  },
  {
    id: "bin-crossing-pag-asa",
    name: "Crossing Pag Asa, Brgy. Enclaro",
    barangay: "Brgy. Enclaro",
    address: "Crossing Pag Asa, Brgy. Enclaro, Binalbagan, Negros Occidental",
    category: "Landmark",
    lat: 10.176861,
    lng: 122.858419,
    keywords: "crossing pag asa pag-asa enclaro aqua fabz station"
  },
  {
    id: "bin-san-vicente",
    name: "Brgy. San Vicente",
    barangay: "Brgy. San Vicente",
    address: "Brgy. San Vicente, Binalbagan",
    category: "Barangay",
    lat: 10.199891,
    lng: 122.872182,
    keywords: "san vicente binalbagan"
  },
  {
    id: "bin-san-jose",
    name: "Brgy. San Jose",
    barangay: "Brgy. San Jose",
    address: "Brgy. San Jose, Binalbagan",
    category: "Barangay",
    lat: 10.199927,
    lng: 122.893686,
    keywords: "san jose binalbagan"
  },
  {
    id: "bin-bagroy",
    name: "Brgy. Bagroy",
    barangay: "Brgy. Bagroy",
    address: "Brgy. Bagroy, Binalbagan",
    category: "Barangay",
    lat: 10.205505,
    lng: 122.944818,
    keywords: "bagroy binalbagan"
  },
  {
    id: "bin-payao",
    name: "Brgy. Payao",
    barangay: "Brgy. Payao",
    address: "Brgy. Payao, Binalbagan",
    category: "Barangay",
    lat: 10.175631,
    lng: 122.944446,
    keywords: "payao binalbagan"
  },
  {
    id: "bin-bi-ao",
    name: "Brgy. Bi-ao",
    barangay: "Brgy. Bi-ao",
    address: "Brgy. Bi-ao, Binalbagan",
    category: "Barangay",
    lat: 10.119661,
    lng: 122.981366,
    keywords: "bi-ao biao binalbagan"
  },
  {
    id: "bin-santol",
    name: "Brgy. Santol",
    barangay: "Brgy. Santol",
    address: "Brgy. Santol, Binalbagan",
    category: "Barangay",
    lat: 10.132632,
    lng: 123.01815,
    keywords: "santol binalbagan"
  },
  {
    id: "bin-amontay",
    name: "Brgy. Amontay",
    barangay: "Brgy. Amontay",
    address: "Brgy. Amontay, Binalbagan",
    category: "Barangay",
    lat: 10.130193,
    lng: 123.079713,
    keywords: "amontay binalbagan"
  },
  {
    id: "bin-public-market",
    name: "Binalbagan Public Market",
    barangay: "Brgy. San Pedro",
    address: "Don Pedro Yulo Ave., Brgy. San Pedro, Binalbagan",
    category: "Landmark",
    lat: 10.194888,
    lng: 122.861837,
    keywords: "public market merkado tienda don pedro yulo san pedro"
  },
  {
    id: "bin-rizal-st",
    name: "Rizal Street",
    barangay: "Brgy. Poblacion",
    address: "Rizal St., Brgy. Poblacion, Binalbagan",
    category: "Street",
    lat: 10.1935,
    lng: 122.8586,
    keywords: "rizal street st poblacion"
  },
  {
    id: "bin-municipal-hall",
    name: "Binalbagan Municipal Hall & Plaza",
    barangay: "Brgy. Poblacion",
    address: "Municipal Hall Compound, Brgy. Poblacion, Binalbagan",
    category: "Landmark",
    lat: 10.1939,
    lng: 122.8589,
    keywords: "municipal hall town plaza munisipyo poblacion"
  },
  {
    id: "bin-bcc",
    name: "Binalbagan Catholic College (BCC)",
    barangay: "Brgy. Poblacion",
    address: "Brgy. Poblacion, Binalbagan",
    category: "Landmark",
    lat: 10.1943,
    lng: 122.8594,
    keywords: "binalbagan catholic college school campus bcc"
  },
  {
    id: "bin-biscom",
    name: "BISCOM / Sugar Central Area",
    barangay: "Brgy. Progreso",
    address: "BISCOM Compound, Brgy. Progreso, Binalbagan",
    category: "Landmark",
    lat: 10.1982,
    lng: 122.8632,
    keywords: "biscom sugar central mill progreso"
  }
];

function isInsideBinalbaganBounds(lat, lng) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= BINALBAGAN_BOUNDS.minLat &&
    lat <= BINALBAGAN_BOUNDS.maxLat &&
    lng >= BINALBAGAN_BOUNDS.minLng &&
    lng <= BINALBAGAN_BOUNDS.maxLng
  );
}

function searchLocalBinalbaganPlaces(query, limit = 8) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) {
    return BINALBAGAN_PLACES.slice(0, limit);
  }
  const scored = [];
  for (const place of BINALBAGAN_PLACES) {
    const nameL = place.name.toLowerCase();
    const brgyL = place.barangay.toLowerCase();
    const addrL = place.address.toLowerCase();
    const kwL = (place.keywords || "").toLowerCase();
    let score = 0;
    if (nameL.startsWith(q) || brgyL.replace(/^brgy\.\s*/, "").startsWith(q)) {
      score = 3;
    } else if (nameL.includes(q) || brgyL.includes(q)) {
      score = 2;
    } else if (addrL.includes(q) || kwL.includes(q)) {
      score = 1;
    }
    if (score > 0) {
      scored.push({ place, score });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.place.name.localeCompare(b.place.name));
  return scored.slice(0, limit).map((s) => s.place);
}

async function searchBinalbaganPlaces(query) {
  const trimmed = String(query || "").trim();
  const local = searchLocalBinalbaganPlaces(trimmed, 8);
  if (trimmed.length < 2) {
    return local;
  }
  try {
    const res = await apiFetch(`/api/places/search?q=${encodeURIComponent(trimmed)}`);
    const remote = Array.isArray(res?.places) ? res.places : [];
    const seen = new Set(local.map((p) => p.name.toLowerCase()));
    const merged = [...local];
    for (const r of remote) {
      const lat = Number(r.lat);
      const lng = Number(r.lng);
      if (!isInsideBinalbaganBounds(lat, lng)) continue;
      const key = String(r.name || "").trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push({
        id: r.id || `osm-${lat}-${lng}`,
        name: r.name,
        barangay: r.barangay || "",
        address: r.address || r.displayName || r.name,
        category: r.category || "Binalbagan",
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6))
      });
    }
    return merged.slice(0, 10);
  } catch {
    return local;
  }
}

export {
  BINALBAGAN_BOUNDS,
  BINALBAGAN_PLACES,
  isInsideBinalbaganBounds,
  searchBinalbaganPlaces,
  searchLocalBinalbaganPlaces
};
