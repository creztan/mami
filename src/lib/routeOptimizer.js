function toRad(deg) {
  return (deg * Math.PI) / 180;
}

export function haversineKm(lat1, lng1, lat2, lng2) {
  const aLat = Number(lat1);
  const aLng = Number(lng1);
  const bLat = Number(lat2);
  const bLng = Number(lng2);
  if (
    !Number.isFinite(aLat) ||
    !Number.isFinite(aLng) ||
    !Number.isFinite(bLat) ||
    !Number.isFinite(bLng)
  ) {
    return 0;
  }
  const R = 6371;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const a =
    sinLat * sinLat +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * sinLng * sinLng;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function formatDistance(km) {
  const val = Number(km || 0);
  if (!Number.isFinite(val) || val <= 0) return "0 m";
  if (val < 1) {
    return `${Math.max(10, Math.round(val * 1000))} m`;
  }
  return `${val.toFixed(2)} km`;
}

export function estimateMinutes(km, speedKmh = 24) {
  const val = Number(km || 0);
  if (!Number.isFinite(val) || val <= 0) return 0;
  return Math.max(1, Math.round((val / speedKmh) * 60));
}

function computeOpenPathDistance(origin, stops) {
  if (!stops || stops.length === 0) return 0;
  let total = haversineKm(origin.lat, origin.lng, stops[0].lat, stops[0].lng);
  for (let i = 1; i < stops.length; i += 1) {
    total += haversineKm(stops[i - 1].lat, stops[i - 1].lng, stops[i].lat, stops[i].lng);
  }
  return total;
}

function twoOptOpenPath(origin, initialOrder) {
  if (initialOrder.length <= 2) return initialOrder;
  let best = [...initialOrder];
  let improved = true;
  let guard = 0;

  while (improved && guard < 40) {
    improved = false;
    guard += 1;
    for (let i = 0; i < best.length - 1; i += 1) {
      const prevPoint = i === 0 ? origin : best[i - 1];
      for (let j = i + 1; j < best.length; j += 1) {
        const nextPoint = j + 1 < best.length ? best[j + 1] : null;
        const currentCost =
          haversineKm(prevPoint.lat, prevPoint.lng, best[i].lat, best[i].lng) +
          (nextPoint
            ? haversineKm(best[j].lat, best[j].lng, nextPoint.lat, nextPoint.lng)
            : 0);
        const swappedCost =
          haversineKm(prevPoint.lat, prevPoint.lng, best[j].lat, best[j].lng) +
          (nextPoint
            ? haversineKm(best[i].lat, best[i].lng, nextPoint.lat, nextPoint.lng)
            : 0);
        if (swappedCost + 0.0005 < currentCost) {
          const reversedSegment = best.slice(i, j + 1).reverse();
          best = [...best.slice(0, i), ...reversedSegment, ...best.slice(j + 1)];
          improved = true;
        }
      }
    }
  }

  return best;
}

export function optimizeDeliveryRoute({ origin, stops = [] }) {
  const safeOrigin = {
    name: origin?.name || "Aqua Fabz Station",
    lat: Number.isFinite(Number(origin?.lat)) ? Number(origin.lat) : 10.176861,
    lng: Number.isFinite(Number(origin?.lng)) ? Number(origin.lng) : 122.858419
  };

  const validStops = (Array.isArray(stops) ? stops : [])
    .map((s) => ({
      ...s,
      lat: Number(s.lat),
      lng: Number(s.lng)
    }))
    .filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lng));

  if (validStops.length === 0) {
    return {
      origin: safeOrigin,
      routingMode: "local-2opt",
      nearestStop: null,
      optimizedStops: [],
      totalDistanceKm: 0,
      baselineDistanceKm: 0,
      distanceSavedKm: 0,
      percentSaved: 0,
      estimatedMinutes: 0,
      baselineMinutes: 0,
      minutesSaved: 0,
      polylinePoints: [[safeOrigin.lat, safeOrigin.lng]],
      clusters: [],
      recommendations: []
    };
  }

  const baselineDistanceKm = computeOpenPathDistance(safeOrigin, validStops);

  // Nearest-neighbor greedy tour from safeOrigin
  const remaining = [...validStops];
  const greedyOrder = [];
  let cursor = safeOrigin;
  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDist = haversineKm(cursor.lat, cursor.lng, remaining[0].lat, remaining[0].lng);
    for (let i = 1; i < remaining.length; i += 1) {
      const dist = haversineKm(cursor.lat, cursor.lng, remaining[i].lat, remaining[i].lng);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    const [picked] = remaining.splice(bestIdx, 1);
    greedyOrder.push(picked);
    cursor = picked;
  }

  // 2-Opt refinement to eliminate crossings and backtracking
  const refined = twoOptOpenPath(safeOrigin, greedyOrder);

  // Also check if nearest-stop distance from origin is explicitly tracked
  let nearestRaw = validStops[0];
  let nearestRawDist = haversineKm(safeOrigin.lat, safeOrigin.lng, nearestRaw.lat, nearestRaw.lng);
  for (let i = 1; i < validStops.length; i += 1) {
    const d = haversineKm(safeOrigin.lat, safeOrigin.lng, validStops[i].lat, validStops[i].lng);
    if (d < nearestRawDist) {
      nearestRawDist = d;
      nearestRaw = validStops[i];
    }
  }

  let cumulativeKm = 0;
  let prev = safeOrigin;
  const optimizedStops = refined.map((stop, idx) => {
    const legKm = haversineKm(prev.lat, prev.lng, stop.lat, stop.lng);
    cumulativeKm += legKm;
    const fromOriginKm = haversineKm(safeOrigin.lat, safeOrigin.lng, stop.lat, stop.lng);
    prev = stop;
    return {
      ...stop,
      stepNumber: idx + 1,
      distanceFromOriginKm: Number(fromOriginKm.toFixed(3)),
      legDistanceKm: Number(legKm.toFixed(3)),
      cumulativeDistanceKm: Number(cumulativeKm.toFixed(3)),
      legMinutes: estimateMinutes(legKm),
      cumulativeMinutes: estimateMinutes(cumulativeKm)
    };
  });

  const totalDistanceKm = Number(cumulativeKm.toFixed(3));
  const baselineRounded = Number(baselineDistanceKm.toFixed(3));
  const distanceSavedKm = Number(Math.max(0, baselineRounded - totalDistanceKm).toFixed(3));
  const percentSaved =
    baselineRounded > 0.01
      ? Math.max(0, Math.round((distanceSavedKm / baselineRounded) * 100))
      : 0;
  const estimatedMinutes = estimateMinutes(totalDistanceKm);
  const baselineMinutes = estimateMinutes(baselineRounded);
  const minutesSaved = Math.max(0, baselineMinutes - estimatedMinutes);

  // Detect barangay batching clusters
  const byBarangay = new Map();
  for (const s of optimizedStops) {
    const label = String(s.barangay || "").trim() || "Unspecified Barangay";
    const key = label.toLowerCase();
    if (!byBarangay.has(key)) {
      byBarangay.set(key, { barangay: label, stops: [] });
    }
    byBarangay.get(key).stops.push(s);
  }
  const clusters = Array.from(byBarangay.values())
    .filter((c) => c.stops.length >= 2)
    .map((c) => ({
      barangay: c.barangay,
      count: c.stops.length,
      deliveryNumbers: c.stops.map((s) => s.delivery_no || s.order_no || s.customer_name)
    }))
    .sort((a, b) => b.count - a.count);

  const recommendations = [];
  const firstStop = optimizedStops[0];
  recommendations.push({
    type: "nearest",
    title: "Deliver Nearest First",
    detail: `Go to ${firstStop.delivery_no || firstStop.customer_name} (${firstStop.customer_name}) first — only ${formatDistance(firstStop.distanceFromOriginKm)} (about ${estimateMinutes(firstStop.distanceFromOriginKm)} min) from ${safeOrigin.name}.`
  });

  if (optimizedStops.length > 1) {
    if (distanceSavedKm >= 0.05 && percentSaved >= 2) {
      recommendations.push({
        type: "savings",
        title: "Avoid Going Back & Forth",
        detail: `Following Stop 1 to Stop ${optimizedStops.length} saves ${formatDistance(distanceSavedKm)} (${percentSaved}% shorter, about ${minutesSaved} min faster) than the original order.`
      });
    } else {
      recommendations.push({
        type: "savings",
        title: "Best Route Ready",
        detail: `Total ${optimizedStops.length}-stop trip is ${formatDistance(totalDistanceKm)} (about ${estimatedMinutes} min) with minimal extra travel.`
      });
    }
  }

  for (const cl of clusters.slice(0, 2)) {
    recommendations.push({
      type: "cluster",
      title: `Deliver ${cl.barangay} Together`,
      detail: `${cl.count} deliveries (${cl.deliveryNumbers.join(", ")}) are in ${cl.barangay}. Send them in one trip to save time.`
    });
  }

  const unassignedCount = optimizedStops.filter(
    (s) => !s.assigned_personnel || String(s.assigned_personnel).toLowerCase() === "unassigned"
  ).length;
  if (unassignedCount > 0) {
    recommendations.push({
      type: "dispatch",
      title: "Needs a Rider",
      detail: `${unassignedCount} ${unassignedCount > 1 ? "deliveries do" : "delivery does"} not have a rider yet. Assign an available driver so they leave on time.`
    });
  }

  return {
    origin: safeOrigin,
    routingMode: "local-2opt",
    nearestStop: {
      id: firstStop.id,
      delivery_no: firstStop.delivery_no,
      order_no: firstStop.order_no,
      customer_name: firstStop.customer_name,
      barangay: firstStop.barangay,
      distanceKm: firstStop.distanceFromOriginKm,
      estimatedMinutes: estimateMinutes(firstStop.distanceFromOriginKm)
    },
    closestRawStopId: nearestRaw.id,
    optimizedStops,
    totalDistanceKm,
    baselineDistanceKm: baselineRounded,
    distanceSavedKm,
    percentSaved,
    estimatedMinutes,
    baselineMinutes,
    minutesSaved,
    polylinePoints: [
      [safeOrigin.lat, safeOrigin.lng],
      ...optimizedStops.map((s) => [s.lat, s.lng])
    ],
    clusters,
    recommendations
  };
}
