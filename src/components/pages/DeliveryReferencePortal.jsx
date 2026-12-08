import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Printer, Route, Truck } from "lucide-react";
import { apiFetch, formatCurrency, formatDateTime } from "../../lib/api";
import { formatDistance, optimizeDeliveryRoute } from "../../lib/routeOptimizer";
import { LocationMap } from "../common/LocationMap";
const DeliveryReferencePortal = ({
  initialToken = null,
  onBack,
  backLabel = "Back to Login"
}) => {
  const [station, setStation] = useState(null);
  const [deliveries, setDeliveries] = useState([]);
  const [roster, setRoster] = useState([]);
  const [personnelFilter, setPersonnelFilter] = useState("All");
  const [statusFilter, setStatusFilter] = useState("All");
  const [routeSort, setRouteSort] = useState(true);
  const [selectedDelivery, setSelectedDelivery] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const load = async () => {
      setLoading(true);
      setError("");
      try {
        if (initialToken) {
          const data = await apiFetch(
            `/api/public/delivery-reference/${encodeURIComponent(initialToken)}`
          );
          setStation(data.station);
          setDeliveries([data.delivery]);
          setSelectedDelivery(data.delivery);
        } else {
          const params = new URLSearchParams();
          if (personnelFilter !== "All") params.set("personnel", personnelFilter);
          if (statusFilter !== "All") params.set("status", statusFilter);
          const data = await apiFetch(`/api/public/delivery-reference?${params.toString()}`);
          setStation(data.station);
          setRoster(data.personnelRoster);
          setDeliveries(data.deliveries);
          if (data.deliveries.length > 0 && !selectedDelivery) {
            setSelectedDelivery(data.deliveries[0]);
          } else if (selectedDelivery) {
            const match = data.deliveries.find((d) => d.id === selectedDelivery.id) || data.deliveries[0] || null;
            setSelectedDelivery(match);
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Unable to load delivery reference.");
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [initialToken, personnelFilter, statusFilter]);
  const routePlan = useMemo(() => {
    if (initialToken || !station || deliveries.length === 0) return null;
    const openStops = deliveries.filter(
      (d) =>
        ["Pending", "Preparing", "Out for Delivery"].includes(d.status) &&
        Number.isFinite(Number(d.lat)) &&
        Number.isFinite(Number(d.lng))
    );
    if (openStops.length === 0) return null;
    return optimizeDeliveryRoute({ origin: station, stops: openStops });
  }, [initialToken, station, deliveries]);

  const stopMetaById = useMemo(() => {
    const map = new Map();
    if (routePlan?.optimizedStops) {
      routePlan.optimizedStops.forEach((s) => map.set(String(s.id), s));
    }
    return map;
  }, [routePlan]);

  const orderedDeliveries = useMemo(() => {
    if (initialToken || !routeSort || stopMetaById.size === 0) return deliveries;
    const open = [];
    const rest = [];
    for (const d of deliveries) {
      if (stopMetaById.has(String(d.id))) open.push(d);
      else rest.push(d);
    }
    open.sort(
      (a, b) =>
        (stopMetaById.get(String(a.id))?.stepNumber || 999) -
        (stopMetaById.get(String(b.id))?.stepNumber || 999)
    );
    return [...open, ...rest];
  }, [initialToken, routeSort, stopMetaById, deliveries]);

  const mapPins = useMemo(() => {
    const list = [];
    if (station) {
      list.push({
        id: "station",
        label: station.name,
        sublabel: "Starting Station",
        address: station.address,
        lat: station.lat,
        lng: station.lng,
        kind: "station"
      });
    }
    const itemsToShow =
      !initialToken && routeSort && stopMetaById.size > 0
        ? orderedDeliveries.filter((d) => stopMetaById.has(String(d.id)))
        : selectedDelivery
        ? [selectedDelivery]
        : orderedDeliveries;
    itemsToShow.forEach((d) => {
      if (d.lat && d.lng) {
        const meta = stopMetaById.get(String(d.id));
        list.push({
          id: `del-${d.id}`,
          label: `${d.delivery_no} \xB7 ${d.customer_name}`,
          sublabel: meta
            ? `Stop ${meta.stepNumber} (${meta.stepNumber === 1 ? `${formatDistance(meta.legDistanceKm)} from station` : `${formatDistance(meta.legDistanceKm)} from Stop ${meta.stepNumber - 1}`}) \xB7 ${d.status}`
            : `${d.status} \xB7 Assigned: ${d.assigned_personnel}`,
          address: d.address || "",
          barangay: d.barangay,
          landmark: d.landmark_notes,
          lat: d.lat,
          lng: d.lng,
          kind: d.status === "Delivered" ? "delivered" : "pending",
          stepNumber: !initialToken && routeSort && meta ? meta.stepNumber : null
        });
      }
    });
    return list;
  }, [station, initialToken, routeSort, stopMetaById, orderedDeliveries, selectedDelivery]);

  const mapRoutes = useMemo(() => {
    if (initialToken || !routeSort || !routePlan?.polylinePoints || routePlan.polylinePoints.length < 2) {
      return [];
    }
    return [
      {
        id: "ref-route",
        points: routePlan.polylinePoints,
        color: "#0284c7",
        weight: 4,
        opacity: 0.85,
        label: `Optimized Route · ${formatDistance(routePlan.totalDistanceKm)} (~${routePlan.estimatedMinutes} min)`
      }
    ];
  }, [initialToken, routeSort, routePlan]);
  const statusBadgeColor = (status) => {
    switch (status) {
      case "Delivered":
        return "text-emerald-700";
      case "Out for Delivery":
        return "text-sky-700";
      case "Preparing":
        return "text-amber-700";
      case "Cancelled":
        return "text-red-700";
      default:
        return "text-slate-700";
    }
  };
  return <div className="min-h-screen bg-slate-50">
      <header className="no-print border-b border-slate-200 bg-white px-6 py-4">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <button
    type="button"
    onClick={onBack}
    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
  >
              <ArrowLeft className="h-3.5 w-3.5" />
              {backLabel}
            </button>
            <div>
              <h1 className="font-display text-lg font-bold text-slate-900">
                Delivery Sheet
              </h1>
              <p className="text-xs text-slate-500">
                View-only delivery list and map
              </p>
            </div>
          </div>
          <button
    type="button"
    onClick={() => window.print()}
    className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700"
  >
            <Printer className="h-4 w-4" />
            Print Sheet
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-7xl p-6 space-y-6">
        {!initialToken && <div className="no-print flex flex-wrap items-center gap-4 rounded-xl border border-slate-200 bg-white p-4">
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">
                Driver
              </label>
              <select
    value={personnelFilter}
    onChange={(e) => setPersonnelFilter(e.target.value)}
    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
  >
                <option value="All">All Drivers</option>
                {roster.map((p) => <option key={p} value={p}>
                    {p}
                  </option>)}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">
                Status
              </label>
              <select
    value={statusFilter}
    onChange={(e) => setStatusFilter(e.target.value)}
    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
  >
                <option value="All">All</option>
                <option value="Pending">Pending</option>
                <option value="Preparing">Preparing</option>
                <option value="Out for Delivery">Out for Delivery</option>
                <option value="Delivered">Delivered</option>
              </select>
            </div>
            {routePlan?.nearestStop && (
              <div className="ml-auto flex flex-wrap items-center gap-3">
                <div className="text-xs text-slate-700">
                  <span className="font-semibold text-sky-800">Nearest:</span>{" "}
                  {routePlan.nearestStop.delivery_no} ({formatDistance(routePlan.nearestStop.distanceKm)}) ·{" "}
                  <span className="font-mono">{formatDistance(routePlan.totalDistanceKm)} total</span>
                </div>
                <button
                  type="button"
                  onClick={() => setRouteSort((v) => !v)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold ${
                    routeSort
                      ? "border-sky-600 bg-sky-600 text-white"
                      : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <Route className="h-3.5 w-3.5" />
                  {routeSort ? "Order: Nearest First" : "Order: Original"}
                </button>
              </div>
            )}
          </div>}

        {error && <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
            {error}
          </div>}

        {loading ? <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
            Loading deliveries...
          </div> : deliveries.length === 0 ? <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
            No deliveries found.
          </div> : <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-5 space-y-3">
              {orderedDeliveries.map((d) => {
    const balance = Math.max(0, Number(d.order_total || 0) - Number(d.amount_paid || 0));
    const isSelected = selectedDelivery?.id === d.id;
    const routeMeta = stopMetaById.get(String(d.id));
    return <button
      key={d.id}
      type="button"
      onClick={() => setSelectedDelivery(d)}
      className={`w-full text-left rounded-xl border p-4 transition-colors ${isSelected ? "border-sky-600 bg-sky-50/40" : "border-slate-200 bg-white hover:bg-slate-50"}`}
    >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-900 inline-flex items-center gap-1.5">
                        {!initialToken && routeSort && routeMeta && (
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold font-sans ${routeMeta.stepNumber === 1 ? "bg-emerald-600 text-white" : "bg-slate-900 text-white"}`}>
                            {routeMeta.stepNumber === 1 ? "Stop 1 · Nearest" : `Stop ${routeMeta.stepNumber}`}
                          </span>
                        )}
                        {d.delivery_no} · {d.order_no}
                        {d.is_split_batch && (
                          <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-semibold font-sans text-sky-700">
                            Batch {d.batch_number}/{d.total_batches}
                          </span>
                        )}
                      </span>
                      <span className={`text-xs font-semibold ${statusBadgeColor(d.status)}`}>
                        {d.status}
                      </span>
                    </div>
                    {!initialToken && routeSort && routeMeta && (
                      <div className="mt-1 text-[11px] font-medium text-sky-700 tabular-nums">
                        {routeMeta.stepNumber === 1
                          ? `${formatDistance(routeMeta.distanceFromOriginKm)} from station (~${routeMeta.legMinutes} min)`
                          : `${formatDistance(routeMeta.legDistanceKm)} from Stop ${routeMeta.stepNumber - 1} (~${routeMeta.legMinutes} min)`}
                      </div>
                    )}
                    <div className="mt-1.5 text-sm font-semibold text-slate-900">
                      {d.customer_name}
                    </div>
                    <div className="mt-1 text-xs text-slate-600">{d.address}</div>
                    {d.landmark_notes && <div className="mt-1 text-xs text-slate-500">
                        Landmark: {d.landmark_notes}
                      </div>}
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-xs text-slate-600">
                      <span className="inline-flex items-center gap-1">
                        <Truck className="h-3.5 w-3.5 text-slate-400" />
                        {d.assigned_personnel}
                        {d.delivery_vehicle ? ` (${d.delivery_vehicle})` : ""}
                      </span>
                      <span className="font-mono tabular-nums">
                        Load: {d.load_units || 0} · {formatDateTime(d.scheduled_datetime)}
                      </span>
                    </div>
                    {balance > 0 && d.status !== "Cancelled" && <div className="mt-2 text-xs font-semibold text-amber-700 font-mono tabular-nums">
                        Collect Balance: {formatCurrency(balance)} ({d.payment_status})
                      </div>}
                  </button>;
  })}
            </div>

            <div className="lg:col-span-7 space-y-4">
              {selectedDelivery && <div className="print-area rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
                    <div>
                      <div className="text-xs font-medium text-slate-500">
                        Selected Stop
                      </div>
                      <h2 className="font-display text-lg font-bold text-slate-900">
                        {selectedDelivery.customer_name} ({selectedDelivery.delivery_no})
                        {selectedDelivery.is_split_batch && (
                          <span className="ml-2 align-middle rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-xs font-semibold font-sans text-sky-700">
                            Batch {selectedDelivery.batch_number} of {selectedDelivery.total_batches} · {selectedDelivery.load_units}/{selectedDelivery.total_order_load} load
                          </span>
                        )}
                      </h2>
                      <p className="mt-1 text-xs text-slate-600">
                        Phone: <span className="font-mono">{selectedDelivery.customer_contact}</span> ·
                        Driver: <span className="font-semibold">{selectedDelivery.assigned_personnel}</span>
                        {selectedDelivery.delivery_vehicle ? ` (${selectedDelivery.delivery_vehicle})` : ""} ·
                        Load: <span className="font-mono font-semibold">{selectedDelivery.load_units || 0}</span>
                      </p>
                    </div>
                    <span
    className={`text-sm font-bold ${statusBadgeColor(selectedDelivery.status)}`}
  >
                      {selectedDelivery.status}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                    <div>
                      <div className="font-semibold text-slate-700">Address</div>
                      <div className="mt-1 text-slate-800">{selectedDelivery.address}</div>
                      {selectedDelivery.barangay && <div className="text-slate-500">{selectedDelivery.barangay}</div>}
                      {selectedDelivery.landmark_notes && <div className="mt-1 text-slate-600">
                          Landmark: {selectedDelivery.landmark_notes}
                        </div>}
                      {selectedDelivery.lat && selectedDelivery.lng && <div className="mt-1 font-mono text-slate-500">
                          Pin: {selectedDelivery.lat.toFixed(5)}, {selectedDelivery.lng.toFixed(5)}
                        </div>}
                    </div>
                    <div>
                      <div className="font-semibold text-slate-700">Order & Balance</div>
                      <div className="mt-1 space-y-1">
                        {selectedDelivery.items?.map((it) => <div key={it.id} className="flex justify-between text-slate-700">
                            <span>
                              {it.quantity}× {it.product_name}
                            </span>
                            <span className="font-mono tabular-nums">
                              {formatCurrency(it.line_total)}
                            </span>
                          </div>)}
                        <div className="border-t border-slate-100 pt-1 flex justify-between font-semibold text-slate-900">
                          <span>To Collect</span>
                          <span className="font-mono tabular-nums">
                            {formatCurrency(
    Math.max(
      0,
      Number(selectedDelivery.order_total || 0) - Number(selectedDelivery.amount_paid || 0)
    )
  )}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="no-print">
                    <LocationMap
    centerLat={selectedDelivery.lat || station?.lat || 10.176861}
    centerLng={selectedDelivery.lng || station?.lng || 122.858419}
    zoom={15}
    pins={mapPins}
    routes={mapRoutes}
    fitToContent={!initialToken && routeSort && mapPins.length > 1}
    selectedPinId={`del-${selectedDelivery.id}`}
    heightClass="h-[360px]"
  />
                  </div>
                </div>}
            </div>
          </div>}
      </main>
    </div>;
};
export {
  DeliveryReferencePortal
};
