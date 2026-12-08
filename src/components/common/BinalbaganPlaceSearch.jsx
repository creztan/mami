import { useEffect, useRef, useState } from "react";
import { Loader2, MapPin, Search, X } from "lucide-react";
import { searchBinalbaganPlaces, searchLocalBinalbaganPlaces } from "../../lib/binalbaganPlaces";

const BinalbaganPlaceSearch = ({
  value,
  onChange,
  onSelectPlace,
  onStatusChange,
  placeholder = "Search place, street, or barangay in Binalbagan...",
  buttonLabel = "Locate",
  compact = false
}) => {
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [suggestions, setSuggestions] = useState(() => searchLocalBinalbaganPlaces("", 8));
  const [activeIndex, setActiveIndex] = useState(-1);
  const wrapperRef = useRef(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    const handleOutside = (e) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  useEffect(() => {
    const q = String(value || "").trim();
    const immediate = searchLocalBinalbaganPlaces(q, 8);
    setSuggestions(immediate);
    setActiveIndex(-1);

    if (q.length < 2) {
      setSearching(false);
      return;
    }

    const seq = ++requestSeqRef.current;
    setSearching(true);
    const timer = setTimeout(async () => {
      const merged = await searchBinalbaganPlaces(q);
      if (requestSeqRef.current === seq) {
        setSuggestions(merged);
        setSearching(false);
      }
    }, 280);

    return () => clearTimeout(timer);
  }, [value]);

  const choosePlace = (place) => {
    onChange(place.name);
    setOpen(false);
    setActiveIndex(-1);
    onSelectPlace(place);
  };

  const handleLocateClick = async () => {
    const q = String(value || "").trim();
    if (!q) {
      setOpen(true);
      setSuggestions(searchLocalBinalbaganPlaces("", 8));
      return;
    }
    if (activeIndex >= 0 && suggestions[activeIndex]) {
      choosePlace(suggestions[activeIndex]);
      return;
    }
    setSearching(true);
    const results = await searchBinalbaganPlaces(q);
    setSearching(false);
    setSuggestions(results);
    if (results.length > 0) {
      choosePlace(results[0]);
    } else {
      setOpen(true);
      if (onStatusChange) {
        onStatusChange(
          "No matching place found in Binalbagan. Try a Binalbagan barangay or street, or click directly on the map."
        );
      }
    }
  };

  return (
    <div ref={wrapperRef} className="relative z-30 flex-1 min-w-0">
      <div className="flex flex-wrap gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search
            className={`absolute left-3 ${compact ? "top-2 h-3.5 w-3.5" : "top-2.5 h-4 w-4"} text-slate-400 pointer-events-none`}
          />
          <input
            type="text"
            value={value}
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              onChange(e.target.value);
              setOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setOpen(true);
                setActiveIndex((idx) => (suggestions.length ? Math.min(idx + 1, suggestions.length - 1) : -1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((idx) => Math.max(idx - 1, -1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (open && activeIndex >= 0 && suggestions[activeIndex]) {
                  choosePlace(suggestions[activeIndex]);
                } else {
                  handleLocateClick();
                }
              } else if (e.key === "Escape") {
                setOpen(false);
              }
            }}
            placeholder={placeholder}
            aria-label="Search place in Binalbagan"
            aria-autocomplete="list"
            aria-expanded={open}
            className={`w-full rounded-lg border border-slate-300 bg-white pr-8 text-xs text-slate-900 focus:border-sky-500 focus:outline-none ${compact ? "pl-8 py-1.5" : "pl-9 py-2"}`}
          />
          {value && (
            <button
              type="button"
              onClick={() => {
                onChange("");
                setOpen(true);
              }}
              className={`absolute right-2 ${compact ? "top-1.5" : "top-2"} rounded p-0.5 text-slate-400 hover:text-slate-700`}
              aria-label="Clear place search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={handleLocateClick}
          className={`inline-flex items-center gap-1.5 rounded-lg bg-slate-900 font-semibold text-white hover:bg-slate-800 whitespace-nowrap ${compact ? "px-3 py-1.5 text-xs" : "px-4 py-2 text-xs"}`}
        >
          {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          {buttonLabel}
        </button>
      </div>

      {open && (
        <div
          role="listbox"
          className="absolute left-0 right-0 mt-1 max-h-60 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg divide-y divide-slate-100"
        >
          <div className="flex items-center justify-between bg-slate-50 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            <span>Places in Binalbagan, Negros Occidental</span>
            {searching && <span className="text-sky-600 normal-case font-medium">Searching...</span>}
          </div>

          {suggestions.length === 0 ? (
            <div className="px-3 py-3 text-xs text-slate-500">
              No matching places found in Binalbagan. Suggestions only include locations inside Binalbagan, Negros Occidental.
            </div>
          ) : (
            suggestions.map((place, idx) => (
              <button
                key={place.id}
                type="button"
                role="option"
                aria-selected={idx === activeIndex}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choosePlace(place);
                }}
                className={`w-full flex items-start justify-between gap-3 px-3 py-2 text-left text-xs transition-colors ${idx === activeIndex ? "bg-sky-50 text-sky-900" : "hover:bg-slate-50 text-slate-800"}`}
              >
                <div className="flex items-start gap-2 min-w-0">
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-sky-600 mt-0.5" />
                  <div className="min-w-0">
                    <div className="font-semibold truncate">{place.name}</div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {place.address}
                    </div>
                  </div>
                </div>
                <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                  {place.category}
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
};

export { BinalbaganPlaceSearch };
