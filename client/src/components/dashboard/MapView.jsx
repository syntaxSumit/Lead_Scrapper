import { useEffect, useMemo, useRef } from 'react';
import { MapContainer, TileLayer, CircleMarker, Popup, useMap } from 'react-leaflet';
import { useNavigate } from 'react-router-dom';
import Badge from '../ui/Badge.jsx';
import { scoreBg } from '../../utils/format.js';

const SCORE_COLOR = { HOT: '#22c55e', WARM: '#f59e0b', COLD: '#64748b' };

function MapBoundsUpdater({ positioned, boundsKey }) {
  const map = useMap();
  const positionedRef = useRef(positioned);
  positionedRef.current = positioned;

  useEffect(() => {
    const items = positionedRef.current;
    if (items.length === 0) return;
    if (items.length === 1) {
      map.setView([items[0].lat, items[0].lng], 14);
      return;
    }
    const bounds = items.map(l => [l.lat, l.lng]);
    map.fitBounds(bounds, { padding: [36, 36], maxZoom: 14 });
  }, [map, boundsKey]);

  return null;
}

export default function MapView({ leads }) {
  const navigate = useNavigate();

  const positioned = useMemo(
    () => leads.filter(l => Number.isFinite(l.lat) && Number.isFinite(l.lng)),
    [leads]
  );

  const boundsKey = useMemo(
    () => positioned.map(l => `${l._id}:${l.lat},${l.lng}`).join('|'),
    [positioned]
  );

  const center = positioned.length > 0
    ? [positioned[0].lat, positioned[0].lng]
    : [20.5937, 78.9629];

  return (
    <div className="rounded-xl overflow-hidden border border-border h-[500px]">
      <MapContainer center={center} zoom={13} className="w-full h-full" aria-label="Lead map">
        <TileLayer
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution='© <a href="https://openstreetmap.org">OSM</a>'
        />
        <MapBoundsUpdater positioned={positioned} boundsKey={boundsKey} />
        {positioned.map(lead => (
          <CircleMarker
            key={lead._id}
            center={[lead.lat, lead.lng]}
            radius={8}
            pathOptions={{
              color: SCORE_COLOR[lead.scoreLabel] || '#64748b',
              fillColor: SCORE_COLOR[lead.scoreLabel] || '#64748b',
              fillOpacity: 0.8,
              weight: 2,
            }}
          >
            <Popup>
              <div className="text-sm min-w-[160px]">
                <div className="font-semibold mb-1">{lead.name}</div>
                <div className="text-xs text-slate-400 mb-2">{lead.category}</div>
                <Badge className={scoreBg(lead.scoreLabel)}>
                  Score {lead.leadScore} · {lead.scoreLabel}
                </Badge>
                <br />
                <button
                  type="button"
                  className="mt-2 text-emerald-400 text-xs hover:underline"
                  onClick={() => navigate(`/leads/${lead._id}`)}
                >
                  View details →
                </button>
              </div>
            </Popup>
          </CircleMarker>
        ))}
      </MapContainer>
    </div>
  );
}
