import { useEffect, useMemo, useState } from "react";
import { Edit2, MapPin, X } from "lucide-react";
import { apiFetch } from "../../lib/api";
import { LocationMap } from "../common/LocationMap";
import { BinalbaganPlaceSearch } from "../common/BinalbaganPlaceSearch";

const DeliveryAreasMap = () => {
  const [data, setData] = useState(null);
  const [barangay, setBarangay] = useState("All");
  const [pendingOnly, setPendingOnly] = useState(false);
  const [highlightFrequent, setHighlightFrequent] = useState(true);
  const [selectedPin, setSelectedPin] = useState(null);
  const [loading, setLoading] = useState(true);

  const [editingStation, setEditingStation] = useState(false);
  const [stationName, setStationName] = useState("");
  const [stationAddress, setStationAddress] = useState("");
  const [stationBarangay, setStationBarangay] = useState("");
  const [stationContact, setStationContact] = useState("");
  const [pickedStationCoords, setPickedStationCoords] = useState({
    lat: 10.176861,
    lng: 122.858419
  });
  const [geoQuery, setGeoQuery] = useState("");
  const [geoStatus, setGeoStatus] = useState("");
  const [mapSearchQuery, setMapSearchQuery] = useState("");
  const [mapSearchStatus, setMapSearchStatus] = useState("");
  const [focusedPlace, setFocusedPlace] = useState(null);
  const [stationErr, setStationErr] = useState("");
  const [stationSuccess, setStationSuccess] = useState("");
  const [savingStation, setSavingStation] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (barangay !== "All") params.set("barangay", barangay);
      if (pendingOnly) params.set("pendingOnly", "true");
      const res = await apiFetch(
        `/api/admin/delivery-areas?${params.toString()}`
      );
      setData(res);
    } catch (err) {
      setStationErr(err instanceof Error ? err.message : "Unable to load delivery area map.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [barangay, pendingOnly]);

  const station = data?.station || {
    name: "Aqua Fabz Station",
    address: "Crossing Pag Asa, Brgy. Enclaro, Binalbagan, Negros Occidental",
    barangay: "Brgy. Enclaro",
    contact: "0917-555-0148",
    lat: 10.176861,
    lng: 122.858419
  };
  const locations = data?.locations || [];
  const allBarangays = data?.allBarangays || [];
  const areaFrequency = data?.areaFrequency || [];

  const openEditStation = () => {
    setStationName(station.name || "Aqua Fabz Water Refilling Station");
    setStationAddress(station.address || "");
    setStationBarangay(station.barangay || "Brgy. Enclaro");
    setStationContact(station.contact || "");
    setPickedStationCoords({
      lat: Number(station.lat || 10.176861),
      lng: Number(station.lng || 122.858419)
    });
    setGeoQuery("");
    setGeoStatus("");
    setStationErr("");
    setStationSuccess("");
    setEditingStation(true);
  };

  const handleSelectStationPlace = (place) => {
    setPickedStationCoords({ lat: place.lat, lng: place.lng });
    if (place.barangay) setStationBarangay(place.barangay);
    setGeoStatus(`Located "${place.name}" in Binalbagan. Click the map or drag the blue pin to fine-tune the station HQ.`);
  };

  const handleSaveStation = async (e) => {
    e.preventDefault();
    setStationErr("");
    setStationSuccess("");
    setSavingStation(true);
    try {
      const res = await apiFetch("/api/station", {
        method: "PUT",
        body: JSON.stringify({
          name: stationName.trim(),
          address: stationAddress.trim(),
          barangay: stationBarangay.trim(),
          contact: stationContact.trim(),
          lat: pickedStationCoords.lat,
          lng: pickedStationCoords.lng
        })
      });
      setEditingStation(false);
      setStationSuccess(
        `Updated station location to ${res.station.address} (${Number(res.station.lat).toFixed(5)}, ${Number(res.station.lng).toFixed(5)}).`
      );
      await load();
    } catch (err) {
      setStationErr(err instanceof Error ? err.message : "Unable to update station location.");
    } finally {
      setSavingStation(false);
    }
  };

  const pins = useMemo(() => {
    if (!data) return [];
    const list = [
      {
        id: "station",
        label: station.name,
        sublabel: "Station HQ",
        address: station.address,
        lat: station.lat,
        lng: station.lng,
        kind: "station"
      }
    ];
    locations.forEach((loc) => {
      const isFrequent = highlightFrequent && loc.delivery_count >= 2;
      const isPending = loc.open_orders_count > 0;
      list.push({
        id: loc.id,
        label: `${loc.customer_name} (${loc.label})`,
        sublabel: `${loc.barangay} \xB7 ${loc.delivery_count} deliveries \xB7 ${loc.open_orders_count} open orders`,
        address: loc.address,
        barangay: loc.barangay,
        landmark: loc.landmark_notes,
        lat: loc.lat,
        lng: loc.lng,
        kind: isPending ? "pending" : isFrequent ? "frequent" : "customer",
        deliveryCount: loc.delivery_count,
        openOrdersCount: loc.open_orders_count
      });
    });
    if (focusedPlace) {
      list.push({
        id: "searched-place",
        label: focusedPlace.name,
        sublabel: "Searched Binalbagan Place",
        address: focusedPlace.address || "Binalbagan, Negros Occidental",
        lat: focusedPlace.lat,
        lng: focusedPlace.lng,
        kind: "picked"
      });
    }
    return list;
  }, [data, station, locations, highlightFrequent, focusedPlace]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Delivery Map
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            See customer pins, busy delivery areas, and edit the station pin.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={openEditStation}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          >
            <Edit2 className="h-3.5 w-3.5 text-sky-600" />
            Edit Station Pin
          </button>

          <select
            value={barangay}
            onChange={(e) => setBarangay(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
          >
            <option value="All">All Areas</option>
            {allBarangays.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>

          <label className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={pendingOnly}
              onChange={(e) => setPendingOnly(e.target.checked)}
              className="rounded border-slate-300 text-sky-600"
            />
            Pending Only
          </label>

          <label className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={highlightFrequent}
              onChange={(e) => setHighlightFrequent(e.target.checked)}
              className="rounded border-slate-300 text-sky-600"
            />
            Highlight Busy Areas
          </label>
        </div>
      </div>

      {stationSuccess && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-800">
          {stationSuccess}
        </div>
      )}

      {editingStation && (
        <form
          onSubmit={handleSaveStation}
          className="rounded-xl border border-slate-200 bg-white p-6 space-y-4"
        >
          <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Edit Station Pin
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Click the map or drag the blue pin to move the station across all maps.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setEditingStation(false)}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              aria-label="Close station editor"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {stationErr && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
              {stationErr}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Station Name *
              </label>
              <input
                type="text"
                required
                value={stationName}
                onChange={(e) => setStationName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Street Address *
              </label>
              <input
                type="text"
                required
                value={stationAddress}
                onChange={(e) => setStationAddress(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Barangay
              </label>
              <input
                type="text"
                value={stationBarangay}
                onChange={(e) => setStationBarangay(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Contact Number
              </label>
              <input
                type="text"
                value={stationContact}
                onChange={(e) => setStationContact(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono text-slate-900"
              />
            </div>
          </div>

          <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                <MapPin className="h-3.5 w-3.5 text-sky-600" />
                Click map or drag the blue pin
              </div>
              <div className="flex items-center gap-2 flex-1 max-w-md">
                <BinalbaganPlaceSearch
                  value={geoQuery}
                  onChange={setGeoQuery}
                  onSelectPlace={handleSelectStationPlace}
                  onStatusChange={setGeoStatus}
                  buttonLabel="Locate"
                  compact
                />
              </div>
            </div>

            {geoStatus && <div className="text-[11px] text-slate-600">{geoStatus}</div>}

            <LocationMap
              centerLat={pickedStationCoords.lat}
              centerLng={pickedStationCoords.lng}
              zoom={15}
              pins={pins}
              heightClass="h-[280px]"
              interactivePick
              pickedCoords={pickedStationCoords}
              onPickCoords={(coords) => setPickedStationCoords(coords)}
            />

            <div className="grid grid-cols-2 gap-3 max-w-md">
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Latitude
                </label>
                <input
                  type="number"
                  step="0.000001"
                  required
                  value={pickedStationCoords.lat}
                  onChange={(e) =>
                    setPickedStationCoords({ ...pickedStationCoords, lat: Number(e.target.value) })
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Longitude
                </label>
                <input
                  type="number"
                  step="0.000001"
                  required
                  value={pickedStationCoords.lng}
                  onChange={(e) =>
                    setPickedStationCoords({ ...pickedStationCoords, lng: Number(e.target.value) })
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono tabular-nums"
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditingStation(false)}
              className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingStation}
              className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
            >
              {savingStation ? "Saving..." : "Save Station Pin"}
            </button>
          </div>
        </form>
      )}

      {!editingStation && (loading || !data ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Loading delivery area map...
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-8 rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <BinalbaganPlaceSearch
                value={mapSearchQuery}
                onChange={(val) => {
                  setMapSearchQuery(val);
                  if (!val.trim()) {
                    setFocusedPlace(null);
                    setMapSearchStatus("");
                  }
                }}
                onSelectPlace={(place) => {
                  setFocusedPlace(place);
                  setMapSearchStatus(`Showing "${place.name}" in Binalbagan.`);
                }}
                onStatusChange={setMapSearchStatus}
                placeholder="Search a place, street, or barangay in Binalbagan..."
                buttonLabel="Find on Map"
              />
              {focusedPlace && (
                <button
                  type="button"
                  onClick={() => {
                    setFocusedPlace(null);
                    setMapSearchQuery("");
                    setMapSearchStatus("");
                  }}
                  className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Reset View
                </button>
              )}
            </div>
            {mapSearchStatus && (
              <div className="text-[11px] text-slate-600">{mapSearchStatus}</div>
            )}
            <LocationMap
              centerLat={focusedPlace ? focusedPlace.lat : station.lat}
              centerLng={focusedPlace ? focusedPlace.lng : station.lng}
              zoom={focusedPlace ? 16 : 14}
              pins={pins}
              heightClass="h-[460px]"
              selectedPinId={selectedPin?.id ?? (focusedPlace ? "searched-place" : null)}
              onSelectPin={(pin) => setSelectedPin(pin)}
            />
          </div>

          <div className="lg:col-span-4 space-y-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900">Pin Details</h2>
                <button
                  type="button"
                  onClick={openEditStation}
                  className="text-[11px] font-semibold text-sky-700 hover:underline"
                >
                  Edit Station
                </button>
              </div>
              {selectedPin ? (
                <div className="mt-3 space-y-2 text-xs">
                  <div className="font-semibold text-slate-900">{selectedPin.label}</div>
                  {selectedPin.sublabel && (
                    <div className="text-slate-600">{selectedPin.sublabel}</div>
                  )}
                  <div className="text-slate-700">{selectedPin.address}</div>
                  {selectedPin.landmark && (
                    <div className="text-slate-500">Landmark: {selectedPin.landmark}</div>
                  )}
                  <div className="font-mono text-[11px] text-slate-500">
                    {selectedPin.lat.toFixed(5)}, {selectedPin.lng.toFixed(5)}
                  </div>
                </div>
              ) : (
                <div className="mt-2 space-y-1.5 text-xs text-slate-500">
                  <p>
                    Click any map pin to see the address and delivery details.
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Station: {station.address} ({Number(station.lat).toFixed(4)}, {Number(station.lng).toFixed(4)})
                  </p>
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="border-b border-slate-200 px-5 py-3.5">
                <h2 className="text-sm font-semibold text-slate-900">
                  Deliveries by Area
                </h2>
              </div>
              <div className="divide-y divide-slate-100">
                {areaFrequency.map((area) => (
                  <div
                    key={area.barangay}
                    className="flex items-center justify-between px-5 py-3 text-xs"
                  >
                    <div>
                      <div className="font-medium text-slate-900">{area.barangay}</div>
                      <div className="text-slate-500">{area.locations} saved pins</div>
                    </div>
                    <div className="text-right font-mono tabular-nums">
                      <span
                        className={`font-semibold ${
                          area.deliveries >= 2 ? "text-red-700" : "text-slate-900"
                        }`}
                      >
                        {area.deliveries} deliveries
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h3 className="text-xs font-semibold text-slate-800 mb-2">
                Saved Addresses ({locations.length})
              </h3>
              <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 text-xs">
                {locations.length === 0 ? (
                  <div className="py-3 text-slate-500">
                    No saved pins match this filter.
                  </div>
                ) : (
                  locations.map((loc) => (
                    <button
                      key={loc.id}
                      type="button"
                      onClick={() => {
                        const found = pins.find((p) => p.id === loc.id);
                        if (found) setSelectedPin(found);
                      }}
                      className="w-full py-2 text-left hover:bg-slate-50 flex items-start gap-2"
                    >
                      <MapPin className="h-3.5 w-3.5 shrink-0 text-sky-600 mt-0.5" />
                      <div>
                        <div className="font-medium text-slate-900">{loc.customer_name}</div>
                        <div className="text-slate-500">{loc.address}</div>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
};

export { DeliveryAreasMap };
