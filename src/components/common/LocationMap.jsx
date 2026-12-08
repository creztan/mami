import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  APILoadingStatus,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  Polyline,
  useAdvancedMarkerRef,
  useApiLoadingStatus,
  useMap
} from "@vis.gl/react-google-maps";
import {
  AlertTriangle,
  ExternalLink,
  LocateFixed,
  Map as MapIcon,
  Maximize2,
  Minimize2,
  Navigation,
  Satellite,
  Scan
} from "lucide-react";

const PIN_COLORS = {
  station: { bg: "#0f172a", accent: "#38bdf8", label: "Aqua Fabz Station" },
  vending: { bg: "#0d9488", accent: "#ffffff", label: "Vending Machine" },
  customer: { bg: "#0284c7", accent: "#ffffff", label: "Customer Pin" },
  pending: { bg: "#d97706", accent: "#ffffff", label: "Open Delivery" },
  frequent: { bg: "#dc2626", accent: "#ffffff", label: "Frequent Area" },
  delivered: { bg: "#059669", accent: "#ffffff", label: "Delivered" },
  picked: { bg: "#0284c7", accent: "#ffffff", label: "Selected Pin" }
};

const PinSymbol = ({ kind, size = 20 }) => {
  const cfg = PIN_COLORS[kind] || PIN_COLORS.customer;
  const height = Math.round(size * 1.2);
  if (kind === "station") {
    return (
      <svg
        width={size}
        height={height}
        viewBox="0 0 28 34"
        className="shrink-0 drop-shadow-xs"
        aria-hidden="true"
      >
        <path
          d="M4 7C4 3.686 6.686 1 10 1H18C21.314 1 24 3.686 24 7V21C24 24.314 21.314 27 18 27H16.6L14 32.5L11.4 27H10C6.686 27 4 24.314 4 21V7Z"
          fill={cfg.bg}
          stroke="#ffffff"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path
          d="M14 8.2L8.4 13.1H10.1V19H12.9V15.4H15.1V19H17.9V13.1H19.6L14 8.2Z"
          fill="#38bdf8"
        />
        <path d="M12.9 19V15.4H15.1V19" fill="#ffffff" />
      </svg>
    );
  }
  return (
    <svg
      width={size}
      height={height}
      viewBox="0 0 28 34"
      className="shrink-0 drop-shadow-xs"
      aria-hidden="true"
    >
      <path
        d="M14 1.5C7.649 1.5 2.5 6.649 2.5 13C2.5 20.85 11.75 29.8 13.42 31.34C13.75 31.65 14.25 31.65 14.58 31.34C16.25 29.8 25.5 20.85 25.5 13C25.5 6.649 20.351 1.5 14 1.5Z"
        fill={cfg.bg}
        stroke="#ffffff"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      {kind === "vending" && (
        <>
          <rect
            x="10.2"
            y="9"
            width="7.6"
            height="9.5"
            rx="1.4"
            fill="none"
            stroke="#ffffff"
            strokeWidth="1.5"
          />
          <rect x="11.8" y="10.8" width="4.4" height="3.2" rx="0.6" fill="#ffffff" />
          <circle cx="14" cy="16.2" r="1.1" fill="#ffffff" />
        </>
      )}
      {kind === "customer" && (
        <>
          <circle cx="14" cy="11.1" r="2.1" fill="#ffffff" />
          <path
            d="M10.1 17.5C10.1 15.4 11.8 14.1 14 14.1C16.2 14.1 17.9 15.4 17.9 17.5"
            fill="#ffffff"
          />
        </>
      )}
      {kind === "pending" && (
        <>
          <path
            d="M14 9L18.2 11.3V15.9L14 18.2L9.8 15.9V11.3L14 9Z"
            fill="none"
            stroke="#ffffff"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path
            d="M9.8 11.3L14 13.6L18.2 11.3M14 13.6V18.2"
            stroke="#ffffff"
            strokeWidth="1.3"
            strokeLinejoin="round"
            fill="none"
          />
        </>
      )}
      {kind === "frequent" && (
        <path
          d="M14 8.6L15.45 12.15L19 13.6L15.45 15.05L14 18.6L12.55 15.05L9 13.6L12.55 12.15L14 8.6Z"
          fill="#ffffff"
        />
      )}
      {kind === "delivered" && (
        <path
          d="M9.6 13.7L12.6 16.7L18.6 10.6"
          fill="none"
          stroke="#ffffff"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {kind === "picked" && (
        <>
          <circle
            cx="14"
            cy="13.6"
            r="4.2"
            fill="none"
            stroke="#ffffff"
            strokeWidth="1.5"
          />
          <path
            d="M14 11V16.2M11.4 13.6H16.6"
            stroke="#ffffff"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </>
      )}
    </svg>
  );
};

const PinVisual = ({ kind, active = false, hovered = false, width = 30, stepNumber = null }) => {
  const showHalo = active || hovered || kind === "picked";
  return (
    <div
      className={`relative select-none transition-transform duration-150 ${
        active || hovered ? "scale-110" : "hover:scale-105"
      }`}
      style={{
        width,
        height: Math.round(width * 1.22),
        filter: showHalo
          ? "drop-shadow(0 0 5px rgba(2,132,199,0.55)) drop-shadow(0 3px 6px rgba(15,23,42,0.35))"
          : "drop-shadow(0 2px 5px rgba(15,23,42,0.32))"
      }}
    >
      <PinSymbol kind={kind} size={width} />
      {stepNumber !== null && stepNumber !== undefined && (
        <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-slate-900 text-white border-[1.5px] border-white text-[10px] font-bold leading-[15px] text-center font-mono shadow-sm">
          {stepNumber}
        </span>
      )}
    </div>
  );
};

const PinMarker = ({
  pin,
  zIndex,
  isSelected,
  isHovered,
  onHover,
  onPinClick,
  onRegisterMarker
}) => {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const width = pin.kind === "station" ? 34 : isSelected ? 33 : 28;

  useEffect(() => {
    onRegisterMarker(pin.id, marker);
    return () => onRegisterMarker(pin.id, null);
  }, [pin.id, marker, onRegisterMarker]);

  return (
    <AdvancedMarker
      ref={markerRef}
      position={{ lat: Number(pin.lat), lng: Number(pin.lng) }}
      zIndex={zIndex}
      title={pin.label}
      onClick={() => onPinClick(pin, marker)}
      onMouseEnter={() => onHover(pin.id)}
      onMouseLeave={() => onHover(null)}
    >
      <PinVisual
        kind={pin.kind}
        active={isSelected}
        hovered={isHovered}
        width={width}
        stepNumber={pin.stepNumber ?? null}
      />
    </AdvancedMarker>
  );
};

const MapCameraController = ({
  centerLat,
  centerLng,
  zoom,
  fitToContent,
  pinsKey,
  pins,
  isExpanded,
  justPickedRef,
  fitTrigger,
  recenterTrigger,
  containerRef,
  selectedPinId
}) => {
  const map = useMap();
  const prevCenterKeyRef = useRef(`${centerLat},${centerLng}`);
  const prevZoomRef = useRef(zoom);
  const prevFitKeyRef = useRef("");
  const prevSelectedPinIdRef = useRef(selectedPinId);

  const fitBoundsToPins = useCallback(() => {
    if (!map || !window.google?.maps?.LatLngBounds) return false;
    const validPts = pins.filter(
      (p) => Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng))
    );
    if (validPts.length < 2) return false;
    const bounds = new window.google.maps.LatLngBounds();
    validPts.forEach((p) => {
      bounds.extend({ lat: Number(p.lat), lng: Number(p.lng) });
    });
    map.fitBounds(bounds, 48);
    window.google.maps.event.addListenerOnce(map, "idle", () => {
      const currentZoom = map.getZoom();
      if (typeof currentZoom === "number" && currentZoom > 16) {
        map.setZoom(16);
      }
    });
    return true;
  }, [map, pins]);

  useEffect(() => {
    if (!map) return;
    if (fitToContent && pins.length > 1) {
      const key = `${pinsKey}|fit`;
      if (prevFitKeyRef.current !== key) {
        prevFitKeyRef.current = key;
        fitBoundsToPins();
      }
      return;
    }
    prevFitKeyRef.current = "";

    const nextCenterKey = `${centerLat},${centerLng}`;
    const centerChanged = prevCenterKeyRef.current !== nextCenterKey;
    const zoomChanged = prevZoomRef.current !== zoom;

    if (justPickedRef.current) {
      justPickedRef.current = false;
      prevCenterKeyRef.current = nextCenterKey;
      prevZoomRef.current = zoom;
      return;
    }

    if (centerChanged && Number.isFinite(Number(centerLat)) && Number.isFinite(Number(centerLng))) {
      prevCenterKeyRef.current = nextCenterKey;
      map.panTo({ lat: Number(centerLat), lng: Number(centerLng) });
    }
    if (zoomChanged && Number.isFinite(Number(zoom))) {
      prevZoomRef.current = zoom;
      map.setZoom(Number(zoom));
    }
  }, [map, centerLat, centerLng, zoom, fitToContent, pinsKey, pins.length, fitBoundsToPins, justPickedRef]);

  useEffect(() => {
    if (!map || fitTrigger === 0) return;
    fitBoundsToPins();
  }, [map, fitTrigger, fitBoundsToPins]);

  useEffect(() => {
    if (!map || recenterTrigger === 0) return;
    if (Number.isFinite(Number(centerLat)) && Number.isFinite(Number(centerLng))) {
      map.panTo({ lat: Number(centerLat), lng: Number(centerLng) });
      if (Number.isFinite(Number(zoom))) {
        map.setZoom(Number(zoom));
      }
    }
  }, [map, recenterTrigger, centerLat, centerLng, zoom]);

  useEffect(() => {
    if (!map) return;
    if (!selectedPinId) {
      prevSelectedPinIdRef.current = selectedPinId;
      return;
    }
    if (String(prevSelectedPinIdRef.current) === String(selectedPinId)) return;
    prevSelectedPinIdRef.current = selectedPinId;
    const pin = pins.find((p) => String(p.id) === String(selectedPinId));
    if (pin && Number.isFinite(Number(pin.lat)) && Number.isFinite(Number(pin.lng))) {
      map.panTo({ lat: Number(pin.lat), lng: Number(pin.lng) });
    }
  }, [map, selectedPinId, pins]);

  useEffect(() => {
    if (!map || !window.google?.maps?.event) return;
    const timer = setTimeout(() => {
      window.google.maps.event.trigger(map, "resize");
    }, 60);
    return () => clearTimeout(timer);
  }, [map, isExpanded]);

  useEffect(() => {
    if (!map || !containerRef.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (window.google?.maps?.event) {
        window.google.maps.event.trigger(map, "resize");
      }
    });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [map, containerRef]);

  return null;
};

const LocationMap = ({
  centerLat = 10.176861,
  centerLng = 122.858419,
  zoom = 15,
  pins = [],
  routes = [],
  fitToContent = false,
  heightClass = "h-[420px]",
  interactivePick = false,
  pickedCoords = null,
  onPickCoords,
  onSelectPin,
  selectedPinId = null
}) => {
  const apiStatus = useApiLoadingStatus();
  const hasApiKey = Boolean(import.meta.env.VITE_GOOGLE_MAPS_API_KEY);
  const [quotaBlocked, setQuotaBlocked] = useState(false);
  const [mapType, setMapType] = useState("roadmap");
  const [isExpanded, setIsExpanded] = useState(false);
  const [hoveredPinId, setHoveredPinId] = useState(null);
  const [infoPinId, setInfoPinId] = useState(null);
  const [infoMarker, setInfoMarker] = useState(null);
  const [fitTrigger, setFitTrigger] = useState(0);
  const [recenterTrigger, setRecenterTrigger] = useState(0);

  const mapBoxRef = useRef(null);
  const markerInstancesRef = useRef({});
  const justPickedRef = useRef(false);
  const onPickCoordsRef = useRef(onPickCoords);
  const onSelectPinRef = useRef(onSelectPin);

  useEffect(() => {
    onPickCoordsRef.current = onPickCoords;
  }, [onPickCoords]);

  useEffect(() => {
    onSelectPinRef.current = onSelectPin;
  }, [onSelectPin]);

  useEffect(() => {
    const onQuota = () => setQuotaBlocked(true);
    window.addEventListener("gmp-quota-exceeded", onQuota);
    return () => window.removeEventListener("gmp-quota-exceeded", onQuota);
  }, []);

  useEffect(() => {
    if (!isExpanded) return;
    const handleEsc = (e) => {
      if (e.key === "Escape") setIsExpanded(false);
    };
    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  }, [isExpanded]);

  const registerMarker = useCallback((id, markerInstance) => {
    if (markerInstance) {
      markerInstancesRef.current[String(id)] = markerInstance;
    } else {
      delete markerInstancesRef.current[String(id)];
    }
  }, []);

  const validPins = useMemo(
    () =>
      (Array.isArray(pins) ? pins : [])
        .filter((p) => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)))
        .sort((a, b) => Number(b.lat) - Number(a.lat)),
    [pins]
  );

  const pinsKey = useMemo(
    () => validPins.map((p) => `${p.id}:${Number(p.lat).toFixed(5)},${Number(p.lng).toFixed(5)}`).join("|"),
    [validPins]
  );

  useEffect(() => {
    if (!selectedPinId) return;
    const key = String(selectedPinId);
    const marker = markerInstancesRef.current[key];
    if (marker) {
      setInfoPinId(selectedPinId);
      setInfoMarker(marker);
    }
  }, [selectedPinId, pinsKey]);

  const activeInfoPin = useMemo(
    () => validPins.find((p) => String(p.id) === String(infoPinId)) || null,
    [validPins, infoPinId]
  );

  const handlePinClick = useCallback((pin, marker) => {
    setInfoPinId(pin.id);
    if (marker) setInfoMarker(marker);
    if (onSelectPinRef.current) onSelectPinRef.current(pin);
  }, []);

  const handleMapClick = useCallback(
    (ev) => {
      if (interactivePick && onPickCoordsRef.current && ev?.detail?.latLng) {
        const lat = Number(ev.detail.latLng.lat);
        const lng = Number(ev.detail.latLng.lng);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          justPickedRef.current = true;
          onPickCoordsRef.current({
            lat: Number(lat.toFixed(6)),
            lng: Number(lng.toFixed(6))
          });
        }
        return;
      }
      setInfoPinId(null);
      setInfoMarker(null);
    },
    [interactivePick]
  );

  const handlePickedDragEnd = useCallback((e) => {
    const ll = e?.latLng;
    if (!ll || !onPickCoordsRef.current) return;
    const lat = typeof ll.lat === "function" ? ll.lat() : Number(ll.lat);
    const lng = typeof ll.lng === "function" ? ll.lng() : Number(ll.lng);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      justPickedRef.current = true;
      onPickCoordsRef.current({
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6))
      });
    }
  }, []);

  const useFallbackGrid =
    !hasApiKey ||
    quotaBlocked ||
    apiStatus === APILoadingStatus.FAILED ||
    apiStatus === APILoadingStatus.AUTH_FAILURE;

  const minLat = 10.16;
  const maxLat = 10.225;
  const minLng = 122.835;
  const maxLng = 122.885;
  const toPercent = (lat, lng) => {
    const x = ((lng - minLng) / (maxLng - minLng)) * 100;
    const y = (1 - (lat - minLat) / (maxLat - minLat)) * 100;
    return {
      x: Math.max(6, Math.min(94, x)),
      y: Math.max(8, Math.min(92, y))
    };
  };

  const initialCenter = useMemo(
    () => ({
      lat: Number(pickedCoords && interactivePick ? pickedCoords.lat : centerLat) || 10.176861,
      lng: Number(pickedCoords && interactivePick ? pickedCoords.lng : centerLng) || 122.858419
    }),
    // Only capture initial center for defaultCenter
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const mapViewport = (
    <div
      ref={mapBoxRef}
      className={
        isExpanded
          ? "relative w-full flex-1 min-h-[320px] overflow-hidden rounded-lg border border-slate-200 bg-slate-100"
          : `relative w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-100 min-h-[220px] ${heightClass}`
      }
    >
      {!useFallbackGrid ? (
        <>
          <GoogleMap
            mapId="DEMO_MAP_ID"
            internalUsageAttributionIds={["gmp_mcp_codeassist_v1_aistudio"]}
            defaultCenter={initialCenter}
            defaultZoom={Number(zoom) || 15}
            mapTypeId={mapType}
            gestureHandling="greedy"
            clickableIcons={!interactivePick}
            zoomControl={true}
            scaleControl={true}
            mapTypeControl={false}
            streetViewControl={false}
            fullscreenControl={false}
            style={{ width: "100%", height: "100%" }}
            onClick={handleMapClick}
          >
            <MapCameraController
              centerLat={pickedCoords && interactivePick ? pickedCoords.lat : centerLat}
              centerLng={pickedCoords && interactivePick ? pickedCoords.lng : centerLng}
              zoom={zoom}
              fitToContent={fitToContent}
              pinsKey={pinsKey}
              pins={validPins}
              isExpanded={isExpanded}
              justPickedRef={justPickedRef}
              fitTrigger={fitTrigger}
              recenterTrigger={recenterTrigger}
              containerRef={mapBoxRef}
              selectedPinId={selectedPinId}
            />

            {(Array.isArray(routes) ? routes : []).map((route, idx) => {
              const pts = Array.isArray(route?.points)
                ? route.points
                    .filter(
                      (pt) =>
                        Array.isArray(pt) &&
                        pt.length >= 2 &&
                        Number.isFinite(Number(pt[0])) &&
                        Number.isFinite(Number(pt[1]))
                    )
                    .map((pt) => ({ lat: Number(pt[0]), lng: Number(pt[1]) }))
                : [];
              if (pts.length < 2) return null;
              const isDashed = Boolean(route.dashArray);
              return (
                <Polyline
                  key={route.id || idx}
                  path={pts}
                  strokeColor={route.color || "#0284c7"}
                  strokeWeight={route.weight || 4}
                  strokeOpacity={isDashed ? 0 : route.opacity ?? 0.85}
                  geodesic={true}
                  icons={
                    isDashed
                      ? [
                          {
                            icon: {
                              path: "M 0,-1 0,1",
                              strokeOpacity: route.opacity ?? 0.85,
                              scale: Math.max(2, (route.weight || 4) * 0.75)
                            },
                            offset: "0",
                            repeat: "14px"
                          }
                        ]
                      : undefined
                  }
                />
              );
            })}

            {validPins.map((pin, index) => {
              const isSelected = String(selectedPinId) === String(pin.id);
              const isHovered = String(hoveredPinId) === String(pin.id);
              let zIndex = index + 10;
              if (pin.kind === "station") zIndex = 500;
              if (isHovered) zIndex = 999;
              if (isSelected) zIndex = 1000;
              return (
                <PinMarker
                  key={pin.id}
                  pin={pin}
                  zIndex={zIndex}
                  isSelected={isSelected}
                  isHovered={isHovered}
                  onHover={setHoveredPinId}
                  onPinClick={handlePinClick}
                  onRegisterMarker={registerMarker}
                />
              );
            })}

            {interactivePick &&
              pickedCoords &&
              Number.isFinite(Number(pickedCoords.lat)) &&
              Number.isFinite(Number(pickedCoords.lng)) && (
                <AdvancedMarker
                  position={{
                    lat: Number(pickedCoords.lat),
                    lng: Number(pickedCoords.lng)
                  }}
                  draggable={true}
                  zIndex={1200}
                  title="Selected Pin — click map or drag to move"
                  onDragEnd={handlePickedDragEnd}
                >
                  <div className="relative cursor-grab active:cursor-grabbing">
                    <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 h-3 w-3 rounded-full bg-sky-500/35 animate-ping pointer-events-none" />
                    <PinVisual kind="picked" active={true} width={35} />
                  </div>
                </AdvancedMarker>
              )}

            {activeInfoPin && infoMarker && (
              <InfoWindow
                anchor={infoMarker}
                pixelOffset={[0, -4]}
                onCloseClick={() => {
                  setInfoPinId(null);
                  setInfoMarker(null);
                }}
              >
                <div className="min-w-[190px] max-w-[260px] space-y-1 text-slate-900 pr-1">
                  <div className="font-bold text-[13px] leading-snug text-slate-900">
                    {activeInfoPin.stepNumber ? `#${activeInfoPin.stepNumber} · ` : ""}
                    {activeInfoPin.label}
                  </div>
                  {activeInfoPin.sublabel && (
                    <div className="text-[11px] font-medium text-slate-500">
                      {activeInfoPin.sublabel}
                    </div>
                  )}
                  {activeInfoPin.address && (
                    <div className="text-xs text-slate-700 leading-snug">
                      {activeInfoPin.address}
                    </div>
                  )}
                  {activeInfoPin.landmark && (
                    <div className="text-[11px] text-slate-500">
                      Landmark: {activeInfoPin.landmark}
                    </div>
                  )}
                  <div className="pt-1 flex items-center justify-between gap-3 border-t border-slate-100">
                    <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                      {Number(activeInfoPin.lat).toFixed(5)}, {Number(activeInfoPin.lng).toFixed(5)}
                    </span>
                    <a
                      href={`https://www.google.com/maps/dir/?api=1&destination=${Number(activeInfoPin.lat)},${Number(activeInfoPin.lng)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-700 hover:underline whitespace-nowrap"
                    >
                      Directions
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              </InfoWindow>
            )}
          </GoogleMap>

          {/* Interactive Map Controls */}
          <div className="pointer-events-none absolute inset-x-2.5 top-2.5 z-10 flex flex-wrap items-center justify-between gap-2">
            <div className="pointer-events-auto inline-flex items-center rounded-lg border border-slate-200 bg-white/95 p-0.5 shadow-sm backdrop-blur-xs">
              <button
                type="button"
                onClick={() => setMapType("roadmap")}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                  mapType === "roadmap"
                    ? "bg-slate-900 text-white"
                    : "text-slate-700 hover:bg-slate-100"
                }`}
              >
                <MapIcon className="h-3 w-3" />
                Map
              </button>
              <button
                type="button"
                onClick={() => setMapType("hybrid")}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                  mapType === "hybrid"
                    ? "bg-slate-900 text-white"
                    : "text-slate-700 hover:bg-slate-100"
                }`}
              >
                <Satellite className="h-3 w-3" />
                Satellite
              </button>
            </div>

            <div className="pointer-events-auto inline-flex items-center gap-1.5">
              {validPins.length > 1 && (
                <button
                  type="button"
                  onClick={() => setFitTrigger((c) => c + 1)}
                  title="Fit all pins on screen"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
                >
                  <Scan className="h-3.5 w-3.5 text-sky-600" />
                  <span className="hidden sm:inline">Fit All</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setRecenterTrigger((c) => c + 1)}
                title="Recenter map"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
              >
                <LocateFixed className="h-3.5 w-3.5 text-sky-600" />
                <span className="hidden sm:inline">Recenter</span>
              </button>
              <button
                type="button"
                onClick={() => setIsExpanded((v) => !v)}
                title={isExpanded ? "Exit expanded map" : "Expand map"}
                aria-label={isExpanded ? "Exit expanded map" : "Expand map"}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
              >
                {isExpanded ? (
                  <>
                    <Minimize2 className="h-3.5 w-3.5 text-slate-700" />
                    <span className="hidden sm:inline">Done</span>
                  </>
                ) : (
                  <Maximize2 className="h-3.5 w-3.5 text-slate-700" />
                )}
              </button>
            </div>
          </div>

          {apiStatus === APILoadingStatus.LOADING && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-slate-100/80 text-xs font-medium text-slate-600">
              Loading Google Maps...
            </div>
          )}
        </>
      ) : (
        <div
          className="absolute inset-0 bg-slate-50/95 p-3 sm:p-4"
          onClick={(e) => {
            if (!interactivePick || !onPickCoordsRef.current) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const xPct = (e.clientX - rect.left) / rect.width;
            const yPct = (e.clientY - rect.top) / rect.height;
            const lng = minLng + xPct * (maxLng - minLng);
            const lat = maxLat - yPct * (maxLat - minLat);
            onPickCoordsRef.current({
              lat: Number(lat.toFixed(6)),
              lng: Number(lng.toFixed(6))
            });
          }}
        >
          <div className="h-full w-full rounded border border-slate-200 bg-white relative overflow-hidden">
            <div
              className="absolute inset-0 opacity-40"
              style={{
                backgroundImage:
                  "linear-gradient(to right, #e2e8f0 1px, transparent 1px), linear-gradient(to bottom, #e2e8f0 1px, transparent 1px)",
                backgroundSize: "40px 40px"
              }}
            />
            <div className="absolute left-3 top-2.5 text-[11px] font-medium text-slate-500">
              Binalbagan Service Area Reference Grid (Saved Coordinates)
            </div>

            {(Array.isArray(routes) ? routes : []).length > 0 && (
              <svg
                className="absolute inset-0 h-full w-full pointer-events-none"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
              >
                {routes.map((route, idx) => {
                  const pts = (route.points || []).map((pt) => {
                    const p = toPercent(pt[0], pt[1]);
                    return `${p.x},${p.y}`;
                  });
                  if (pts.length < 2) return null;
                  return (
                    <polyline
                      key={route.id || idx}
                      fill="none"
                      stroke={route.color || "#0284c7"}
                      strokeWidth="1.2"
                      strokeDasharray={route.dashArray || undefined}
                      points={pts.join(" ")}
                    />
                  );
                })}
              </svg>
            )}

            {validPins.map((pin) => {
              const pos = toPercent(pin.lat, pin.lng);
              return (
                <button
                  key={pin.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (onSelectPinRef.current) onSelectPinRef.current(pin);
                  }}
                  style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
                  className="absolute -translate-x-1/2 -translate-y-full flex flex-col items-center group focus:outline-none"
                  title={`${pin.label} — ${pin.address}`}
                >
                  <div className="relative">
                    <PinSymbol kind={pin.kind} size={pin.kind === "station" ? 28 : 24} />
                    {pin.stepNumber !== null && pin.stepNumber !== undefined && (
                      <span className="absolute -top-1.5 -right-2 rounded-full border border-white bg-slate-900 px-1 text-[9px] font-bold text-white font-mono">
                        {pin.stepNumber}
                      </span>
                    )}
                  </div>
                  <span className="mt-0.5 whitespace-nowrap rounded bg-slate-900/85 px-1.5 py-0.5 text-[10px] font-medium text-white">
                    {pin.stepNumber ? `#${pin.stepNumber} ` : ""}
                    {pin.label}
                  </span>
                </button>
              );
            })}

            {interactivePick && pickedCoords && (
              <div
                style={{
                  left: `${toPercent(pickedCoords.lat, pickedCoords.lng).x}%`,
                  top: `${toPercent(pickedCoords.lat, pickedCoords.lng).y}%`
                }}
                className="absolute -translate-x-1/2 -translate-y-full pointer-events-none"
              >
                <PinSymbol kind="picked" size={28} />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-2">
      {useFallbackGrid && (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
          <div>
            <span className="font-semibold">Google Maps view unavailable.</span>{" "}
            Showing coordinate reference grid and written delivery addresses below.
          </div>
        </div>
      )}

      {isExpanded ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/60 p-2 sm:p-5">
          <div className="flex h-full w-full max-w-6xl flex-col gap-2.5 rounded-xl border border-slate-200 bg-white p-3 sm:p-4 shadow-2xl">
            <div className="flex items-center justify-between gap-2 px-1">
              <div className="text-xs font-semibold text-slate-900">
                Interactive Delivery Map — Binalbagan
              </div>
              <button
                type="button"
                onClick={() => setIsExpanded(false)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Minimize2 className="h-3.5 w-3.5" />
                Close
              </button>
            </div>
            {mapViewport}
          </div>
        </div>
      ) : (
        mapViewport
      )}

      <div className="rounded-lg border border-slate-200 bg-slate-50/90 px-3.5 py-2.5 text-xs space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 pb-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Map Guide
          </span>
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 whitespace-nowrap">
            <Navigation className="h-3.5 w-3.5 text-slate-400" />
            {interactivePick
              ? "Click map or drag blue pin"
              : "Click any pin for address & directions"}
          </span>
        </div>

        <div className="flex flex-wrap items-start gap-x-5 gap-y-2.5">
          {["station", "vending", "pending", "delivered", "frequent", "customer"]
            .filter((kind) =>
              validPins.length > 0
                ? validPins.some((p) => p.kind === kind)
                : kind !== "vending" && kind !== "delivered"
            )
            .map((kind) => {
              const count = validPins.filter((p) => p.kind === kind).length;
              const legendMeta = {
                station: {
                  title: "Water Station",
                  desc: "Main station"
                },
                vending: {
                  title: "Vending Machine",
                  desc: "Water kiosk"
                },
                customer: {
                  title: "Customer",
                  desc: "Saved address"
                },
                pending: {
                  title: "To Deliver",
                  desc: "Waiting or on the way"
                },
                delivered: {
                  title: "Delivered",
                  desc: "Done"
                },
                frequent: {
                  title: "Busy Area",
                  desc: "2+ deliveries"
                }
              }[kind];
              return (
                <div key={kind} className="inline-flex items-start gap-2">
                  <div className="pt-0.5">
                    <PinSymbol kind={kind} size={20} />
                  </div>
                  <div className="leading-tight">
                    <div className="font-semibold text-slate-800">
                      {legendMeta.title}
                      {count > 0 && (
                        <span className="ml-1 font-mono text-[11px] font-medium text-slate-500 tabular-nums">
                          ({count})
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {legendMeta.desc}
                    </div>
                  </div>
                </div>
              );
            })}
          {interactivePick && (
            <div className="inline-flex items-start gap-2">
              <div className="pt-0.5">
                <PinSymbol kind="picked" size={20} />
              </div>
              <div className="leading-tight">
                <div className="font-semibold text-sky-800">Selected Pin</div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Click map or drag to move
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export { LocationMap };
