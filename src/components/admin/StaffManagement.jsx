import { useEffect, useState } from "react";
import { Edit2, Eye, EyeOff, KeyRound, Plus, UserCheck, UserX } from "lucide-react";
import { apiFetch, formatDateTime } from "../../lib/api";
const VEHICLE_PRESETS = [
  "Tricycle",
  "Motorcycle",
  "Multicab",
  "Pickup Truck",
  "Delivery Van",
  "Pushcart / E-Bike"
];

const StaffManagement = () => {
  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showStaffPassword, setShowStaffPassword] = useState(false);
  const [role, setRole] = useState("Staff");
  const [availability, setAvailability] = useState("Available");
  const [vehicleType, setVehicleType] = useState("Tricycle");
  const [customVehicleMode, setCustomVehicleMode] = useState(false);
  const [minLoadCapacity, setMinLoadCapacity] = useState("1");
  const [maxLoadCapacity, setMaxLoadCapacity] = useState("10");
  const [contactNumber, setContactNumber] = useState("");
  const [resetRequests, setResetRequests] = useState([]);
  const [tempPasswords, setTempPasswords] = useState({});
  const [resolvingId, setResolvingId] = useState(null);
  const loadAccounts = async () => {
    setLoading(true);
    try {
      const [staffRes, reqRes] = await Promise.all([
        apiFetch("/api/staff"),
        apiFetch("/api/staff/reset-requests").catch(() => ({ requests: [] }))
      ]);
      setAccounts(Array.isArray(staffRes.accounts) ? staffRes.accounts : []);
      setResetRequests(Array.isArray(reqRes.requests) ? reqRes.requests : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load staff accounts.");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    loadAccounts();
  }, []);
  const openAdd = () => {
    setEditing(null);
    setName("");
    setUsername("");
    setPassword("");
    setRole("Staff");
    setAvailability("Available");
    setVehicleType("Tricycle");
    setCustomVehicleMode(false);
    setMinLoadCapacity("1");
    setMaxLoadCapacity("10");
    setContactNumber("");
    setError("");
    setShowForm(true);
  };
  const openEdit = (acc) => {
    const vType = acc.vehicle_type || "Tricycle";
    const isPreset = VEHICLE_PRESETS.includes(vType);
    const hasInternalDriverUsername = acc.role === "Driver" && String(acc.username || "").startsWith("drv_");
    setEditing(acc);
    setName(acc.name);
    setUsername(hasInternalDriverUsername ? "" : acc.username || "");
    setPassword("");
    setRole(acc.role === "Driver" ? "Driver" : "Staff");
    setAvailability(acc.availability || "Available");
    setVehicleType(vType);
    setCustomVehicleMode(!isPreset);
    setMinLoadCapacity(String(acc.min_load_capacity ?? 1));
    setMaxLoadCapacity(String(acc.max_load_capacity ?? 10));
    setContactNumber(acc.contact_number || "");
    setError("");
    setShowForm(true);
  };
  const needsCredentialsForStaff =
    role === "Staff" && (!editing || (editing.role === "Driver" && String(editing.username || "").startsWith("drv_")));
  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setSuccess("");
    const minVal = Math.floor(Number(minLoadCapacity));
    const maxVal = Math.floor(Number(maxLoadCapacity));
    if (role === "Driver") {
      if (!vehicleType.trim()) {
        setError("Please enter the driver's vehicle or transport type.");
        return;
      }
      if (!Number.isFinite(minVal) || minVal < 0) {
        setError("Minimum load must be 0 or higher.");
        return;
      }
      if (!Number.isFinite(maxVal) || maxVal < 1) {
        setError("Maximum load must be at least 1.");
        return;
      }
      if (minVal > maxVal) {
        setError("Minimum load cannot be higher than maximum load.");
        return;
      }
    } else if (needsCredentialsForStaff) {
      if (!username.trim()) {
        setError("Username is required for Staff accounts.");
        return;
      }
      if (!password || password.length < 6) {
        setError("Password must be at least 6 characters.");
        return;
      }
    }
    try {
      const driverFields =
        role === "Driver"
          ? {
              availability,
              vehicle_type: vehicleType.trim() || "Tricycle",
              min_load_capacity: minVal,
              max_load_capacity: maxVal
            }
          : {};
      if (editing) {
        await apiFetch(`/api/staff/${editing.id}`, {
          method: "PUT",
          body: JSON.stringify({
            name,
            role,
            contact_number: contactNumber,
            ...driverFields,
            ...(role === "Staff" && needsCredentialsForStaff ? { username: username.trim() } : {}),
            ...(role === "Staff" && password ? { password } : {})
          })
        });
        setSuccess(
          role === "Driver"
            ? `Updated Driver profile for "${name}".`
            : `Updated Staff account "${needsCredentialsForStaff ? username.trim() : editing.username}".`
        );
      } else {
        await apiFetch("/api/staff", {
          method: "POST",
          body: JSON.stringify({
            name,
            role,
            contact_number: contactNumber,
            ...(role === "Staff" ? { username: username.trim(), password } : {}),
            ...driverFields
          })
        });
        setSuccess(
          role === "Driver"
            ? `Added Driver "${name}".`
            : `Created Staff account "${username.trim()}".`
        );
      }
      setShowForm(false);
      loadAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save account.");
    }
  };
  const toggleStatus = async (acc) => {
    setError("");
    setSuccess("");
    const displayLabel = acc.role === "Driver" ? acc.name : acc.username;
    try {
      const nextStatus = acc.status === "active" ? "inactive" : "active";
      await apiFetch(`/api/staff/${acc.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: nextStatus })
      });
      setSuccess(
        nextStatus === "inactive" ? `Disabled "${displayLabel}". Past records are preserved.` : `Enabled "${displayLabel}".`
      );
      loadAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to update staff status.");
    }
  };
  const handleResolveResetRequest = async (reqItem, action) => {
    setError("");
    setSuccess("");
    const newPassword = String(tempPasswords[reqItem.id] || "");
    if (action === "approve" && newPassword.length < 6) {
      setError(`Enter a temporary password (min 6 characters) for ${reqItem.username}.`);
      return;
    }
    setResolvingId(reqItem.id);
    try {
      await apiFetch(`/api/staff/reset-requests/${reqItem.id}/resolve`, {
        method: "POST",
        body: JSON.stringify({
          action,
          ...(action === "approve" ? { new_password: newPassword } : {})
        })
      });
      setTempPasswords((prev) => {
        const next = { ...prev };
        delete next[reqItem.id];
        return next;
      });
      setSuccess(
        action === "approve"
          ? `Temporary password saved for "${reqItem.username}". Share it with the staff member to log in.`
          : `Dismissed password reset request for "${reqItem.username}".`
      );
      await loadAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to resolve password reset request.");
    } finally {
      setResolvingId(null);
    }
  };
  return <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Staff & Drivers
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Add Staff login accounts and Driver profiles. Drivers do not need to log in and use the Quick Delivery Sheet.
          </p>
        </div>
        <button
    type="button"
    onClick={openAdd}
    className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-sky-700"
  >
          <Plus className="h-4 w-4" />
          Add Staff / Driver
        </button>
      </div>

      {success && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-800">
          {success}
        </div>}

      {error && !showForm && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {error}
        </div>}

      {resetRequests.some((r) => r.status === "Pending") && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-900">
            <KeyRound className="h-4 w-4 text-amber-700" />
            Pending Password Reset Requests
          </div>
          <div className="space-y-2.5">
            {resetRequests
              .filter((r) => r.status === "Pending")
              .map((reqItem) => (
                <div
                  key={reqItem.id}
                  className="rounded-lg border border-amber-200 bg-white p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                >
                  <div className="text-xs space-y-0.5">
                    <div className="font-semibold text-slate-900">
                      {reqItem.requester_name}{" "}
                      <span className="font-mono text-slate-600">({reqItem.username})</span>
                    </div>
                    <div className="text-slate-500">
                      Requested {formatDateTime(reqItem.created_at)}
                      {reqItem.note ? ` · Note: ${reqItem.note}` : ""}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={tempPasswords[reqItem.id] || ""}
                      onChange={(e) =>
                        setTempPasswords((prev) => ({ ...prev, [reqItem.id]: e.target.value }))
                      }
                      placeholder="New temp password (min 6)"
                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-mono text-slate-900"
                    />
                    <button
                      type="button"
                      disabled={resolvingId === reqItem.id}
                      onClick={() => handleResolveResetRequest(reqItem, "approve")}
                      className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-60"
                    >
                      {resolvingId === reqItem.id ? "Saving..." : "Set Temp Password"}
                    </button>
                    <button
                      type="button"
                      disabled={resolvingId === reqItem.id}
                      onClick={() => handleResolveResetRequest(reqItem, "dismiss")}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              ))}
          </div>
        </div>
      )}

      {showForm && <form
    onSubmit={handleSubmit}
    className="rounded-xl border border-slate-200 bg-white p-6 space-y-4"
  >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              {editing
                ? `Edit ${editing.role === "Driver" ? "Driver" : "Staff Account"} \u2014 ${editing.name}`
                : role === "Driver"
                ? "Add Driver"
                : "Add Staff Account"}
            </h2>
            <button
    type="button"
    onClick={() => setShowForm(false)}
    className="text-xs text-slate-500 hover:text-slate-800"
  >
              Cancel
            </button>
          </div>

          {error && <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
              {error}
            </div>}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Full Name
              </label>
              <input
    type="text"
    required
    value={name}
    onChange={(e) => setName(e.target.value)}
    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
    placeholder="e.g. Juan Dela Cruz"
  />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Role
              </label>
              <select
    value={role}
    onChange={(e) => setRole(e.target.value)}
    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
  >
                <option value="Staff">Staff (Has Login)</option>
                <option value="Driver">Driver (No Login Needed)</option>
              </select>
            </div>

            {role === "Staff" && <>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Username
                </label>
                <input
                  type="text"
                  required={needsCredentialsForStaff}
                  disabled={!needsCredentialsForStaff}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono text-slate-900 disabled:bg-slate-100"
                  placeholder="unique_username"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {needsCredentialsForStaff ? "Temporary Password" : "New Password (optional)"}
                </label>
                <div className="relative">
                  <input
                    type={showStaffPassword ? "text" : "password"}
                    required={needsCredentialsForStaff}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 pr-9 text-xs text-slate-900"
                    placeholder="Minimum 6 characters"
                  />
                  <button
                    type="button"
                    onClick={() => setShowStaffPassword((v) => !v)}
                    aria-label={showStaffPassword ? "Hide password" : "Show password"}
                    className="absolute inset-y-0 right-0 flex items-center px-2.5 text-slate-400 hover:text-slate-600"
                  >
                    {showStaffPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>
            </>}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Phone Number
              </label>
              <input
    type="text"
    value={contactNumber}
    onChange={(e) => setContactNumber(e.target.value)}
    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono text-slate-900"
    placeholder="0917-000-0000"
  />
            </div>

            {role === "Driver" && <>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Driver Status
                </label>
                <select
                  value={availability}
                  onChange={(e) => setAvailability(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                >
                  <option value="Available">Available</option>
                  <option value="On Delivery">On Delivery</option>
                  <option value="On Break">On Break</option>
                  <option value="Off Duty">Off Duty</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Vehicle / Transport Used
                </label>
                <div className="space-y-2">
                  <select
                    value={customVehicleMode ? "__other__" : vehicleType}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === "__other__") {
                        setCustomVehicleMode(true);
                        setVehicleType("");
                      } else {
                        setCustomVehicleMode(false);
                        setVehicleType(val);
                      }
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                  >
                    {VEHICLE_PRESETS.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                    <option value="__other__">+ Other transport...</option>
                  </select>
                  {customVehicleMode && (
                    <input
                      type="text"
                      required
                      value={vehicleType}
                      onChange={(e) => setVehicleType(e.target.value)}
                      placeholder="e.g. Sidecar Bike, Boat, Van"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                    />
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Min Load per Trip (containers)
                </label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  required
                  value={minLoadCapacity}
                  onChange={(e) => setMinLoadCapacity(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono text-slate-900"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Lowest load advised before leaving for delivery.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Max Load Capacity (containers)
                </label>
                <input
                  type="number"
                  min="1"
                  step="1"
                  required
                  value={maxLoadCapacity}
                  onChange={(e) => setMaxLoadCapacity(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono text-slate-900"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Most containers the vehicle can safely carry at once.
                </p>
              </div>
            </>}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
    type="button"
    onClick={() => setShowForm(false)}
    className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
  >
              Cancel
            </button>
            <button
    type="submit"
    className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700"
  >
              {editing ? "Save Changes" : role === "Driver" ? "Add Driver" : "Create Account"}
            </button>
          </div>
        </form>}

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        {loading ? <div className="p-8 text-center text-sm text-slate-500">Loading accounts...</div> : <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-5 py-3 font-semibold">Full Name</th>
                  <th className="px-5 py-3 font-semibold">Username / Access</th>
                  <th className="px-5 py-3 font-semibold">Role</th>
                  <th className="px-5 py-3 font-semibold">Contact</th>
                  <th className="px-5 py-3 font-semibold">Status</th>
                  <th className="px-5 py-3 font-semibold">Created</th>
                  <th className="px-5 py-3 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {accounts.map((acc) => <tr key={acc.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3 font-medium text-slate-900">{acc.name}</td>
                    <td className="px-5 py-3 font-mono text-slate-700">
                      {acc.role === "Driver" ? (
                        <span className="font-sans text-xs text-slate-400">No login</span>
                      ) : (
                        acc.username
                      )}
                    </td>
                    <td className="px-5 py-3 font-medium text-slate-700">
                      <div className="flex flex-wrap items-center gap-2">
                        <span>{acc.role}</span>
                        {acc.role === "Driver" && acc.status === "active" && (
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                              (acc.availability || "Available") === "Available"
                                ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                : acc.availability === "On Delivery"
                                ? "border-sky-200 bg-sky-50 text-sky-700"
                                : acc.availability === "On Break"
                                ? "border-amber-200 bg-amber-50 text-amber-700"
                                : "border-slate-200 bg-slate-100 text-slate-600"
                            }`}
                          >
                            {acc.availability || "Available"}
                          </span>
                        )}
                      </div>
                      {acc.role === "Driver" && (
                        <div className="mt-1 text-[11px] font-normal text-slate-500">
                          {acc.vehicle_type || "Tricycle"} · Load: Min {acc.min_load_capacity ?? 1} / Max {acc.max_load_capacity ?? 10}
                        </div>
                      )}
                    </td>
                    <td className="px-5 py-3 font-mono text-slate-600">
                      {acc.contact_number || "\u2014"}
                    </td>
                    <td className="px-5 py-3">
                      <span
    className={`font-semibold ${acc.status === "active" ? "text-emerald-700" : "text-red-700"}`}
  >
                        {acc.status === "active" ? "Active" : "Disabled"}
                      </span>
                    </td>
                    <td className="px-5 py-3 font-mono text-slate-500 tabular-nums">
                      {formatDateTime(acc.created_at)}
                    </td>
                    <td className="px-5 py-3 text-right">
                      {acc.role !== "Administrator" ? <div className="inline-flex items-center gap-2">
                          <button
    type="button"
    onClick={() => openEdit(acc)}
    className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
  >
                            <Edit2 className="h-3 w-3" /> Edit
                          </button>
                          <button
    type="button"
    onClick={() => toggleStatus(acc)}
    className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium ${acc.status === "active" ? "border-red-200 text-red-700 hover:bg-red-50" : "border-emerald-200 text-emerald-700 hover:bg-emerald-50"}`}
  >
                            {acc.status === "active" ? <>
                                <UserX className="h-3 w-3" /> Disable
                              </> : <>
                                <UserCheck className="h-3 w-3" /> Enable
                              </>}
                          </button>
                        </div> : <span className="text-slate-400">Primary Admin</span>}
                    </td>
                  </tr>)}
              </tbody>
            </table>
          </div>}
      </div>
    </div>;
};
export {
  StaffManagement
};
