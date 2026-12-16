import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "../../lib/api";
import { formatMoney } from "../../lib/orgSettings";
import { addDays, H, isoDay, msg, payAtTill, type Booking, type Room, type TillBill } from "../../lib/hospitality";
import { Button } from "../../ui/Button";
import { Checkbox, FieldWrap, Input, Select, Textarea } from "../../ui/Field";
import { Modal } from "../../ui/Modal";
import { amountInputToCents, centsToAmountInput, fullDate } from "../../ui/resource/fieldFormat";
import { ListThumb, Photos } from "./Photos";
import "./hospitality.css";

const HOUSEKEEPING: Record<Room["housekeeping"], string> = { clean: "Clean", dirty: "Needs cleaning", out_of_order: "Out of order" };
const STATUS: Record<Booking["status"], string> = {
  requested: "Asked on website",
  booked: "Booked",
  in_house: "Staying",
  checked_out: "Left",
  cancelled: "Cancelled",
};
const day = (d: string) => fullDate(`${d}T12:00:00`, false);

interface Folio extends TillBill {
  booking: Booking;
  charges: { id: string; where: string; total_cents: number }[];
  total_cents: number;
}

/** Hospitality > Rooms: the front desk. Who's staying, who's arriving,
 * which rooms need cleaning, bookings (also from the website), the guest's
 * bill with meals charged to the room, and check-out through the till. */
export function RoomsPage() {
  const [rooms, setRooms] = useState<Room[] | null>(null);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editRoom, setEditRoom] = useState<Room | "new" | null>(null);
  const [booking, setBooking] = useState<Room | null | "any">(null);
  const [folio, setFolio] = useState<Folio | null>(null);
  const [deposit, setDeposit] = useState<{ booking: Booking; amount: string } | null>(null);
  const today = isoDay();

  const load = useCallback(() => {
    Promise.all([api.get<Room[]>(`${H}/rooms`), api.get<Booking[]>(`${H}/bookings`)])
      .then(([r, b]) => {
        setRooms(r);
        setBookings(b);
      })
      .catch((err) => setError(err instanceof ApiError && err.status === 404 ? "Update Friday to use Hospitality." : msg(err)));
  }, []);
  useEffect(load, [load]);

  async function act(id: string, fn: () => Promise<unknown>) {
    setBusy(id);
    setError(null);
    try {
      await fn();
      load();
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(null);
    }
  }
  const takeDeposit = (b: Booking, amount: string) =>
    act(b.id, async () =>
      payAtTill(await api.get<TillBill>(`${H}/bookings/${b.id}/deposit?amount_cents=${amountInputToCents(amount)}`)),
    );
  const openFolio = (b: Booking) => act(b.id, async () => setFolio(await api.get<Folio>(`${H}/bookings/${b.id}/folio`)));

  const live = bookings.filter((b) => b.status !== "cancelled" && b.status !== "checked_out");
  const staying = (r: Room) => live.find((b) => b.room_id === r.id && b.status === "in_house");
  const arriving = (r: Room) => live.find((b) => b.room_id === r.id && b.check_in === today && b.status === "booked");
  const asked = live.filter((b) => b.status === "requested");

  return (
    <div className="page hosp-page">
      <div className="page-header">
        <h1 className="page-title">Rooms</h1>
        <div className="hosp-inline">
          <Button onClick={() => setEditRoom("new")}>Add room</Button>
          <Button variant="primary" disabled={!rooms?.length} onClick={() => setBooking("any")}>
            New booking
          </Button>
        </div>
      </div>
      {error ? <div className="error-banner" role="alert">{error}</div> : null}
      {rooms && rooms.length === 0 ? <p className="field-label">No rooms yet. Add each room with its nightly rate.</p> : null}

      {asked.length ? (
        <section className="hosp-area">
          <h2 className="hosp-h2">Asked on your website</h2>
          <ul className="hosp-list">
            {asked.map((b) => (
              <li key={b.id} className="hosp-booking">
                <div>
                  <strong>{b.guest_name}</strong> · room {b.room_name} · {day(b.check_in)} to {day(b.check_out)} ({b.nights} night{b.nights > 1 ? "s" : ""})
                  <p className="hosp-muted">{[b.phone, b.email, b.note].filter(Boolean).join(" · ")}</p>
                </div>
                <div className="hosp-inline">
                  {b.phone ? <a className="btn btn-secondary btn-sm" href={`tel:${b.phone}`}>Call</a> : null}
                  <Button size="sm" variant="primary" disabled={busy === b.id} onClick={() => void act(b.id, () => api.patch(`${H}/bookings/${b.id}`, { status: "booked" }))}>
                    Confirm
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy === b.id} onClick={() => void act(b.id, () => api.patch(`${H}/bookings/${b.id}`, { status: "cancelled" }))}>
                    Decline
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="hosp-area">
        <h2 className="hosp-h2">Today</h2>
        <ul className="hosp-list">
          {rooms?.map((r) => {
            const guest = staying(r);
            const coming = arriving(r);
            return (
              <li key={r.id} className="hosp-booking">
                <ListThumb what="rooms" id={r.id} photos={r.photos} name={r.name} />
                <div>
                  <button type="button" className="hosp-link" onClick={() => setEditRoom(r)}>
                    <strong>{r.name}</strong>
                  </button>{" "}
                  <span className="hosp-muted">
                    {[r.room_type, `${formatMoney(r.rate_cents, { whole: true })} a night`, HOUSEKEEPING[r.housekeeping]].filter(Boolean).join(" · ")}
                  </span>
                  <p>{guest ? `${guest.guest_name}, leaving ${day(guest.check_out)}` : coming ? `${coming.guest_name} arrives today` : "Free tonight"}</p>
                </div>
                <div className="hosp-inline">
                  {coming && !guest ? (
                    <Button size="sm" variant="primary" disabled={busy === coming.id || r.housekeeping !== "clean"} onClick={() => void act(coming.id, () => api.post(`${H}/bookings/${coming.id}/check-in`))}>
                      Check in
                    </Button>
                  ) : null}
                  {guest ? (
                    <Button size="sm" variant="primary" disabled={busy === guest.id} onClick={() => void openFolio(guest)}>
                      Bill and check out
                    </Button>
                  ) : null}
                  {r.housekeeping !== "clean" ? (
                    <Button size="sm" disabled={busy === r.id} onClick={() => void act(r.id, () => api.post(`${H}/rooms/${r.id}/housekeeping`, { housekeeping: "clean" }))}>
                      Cleaned
                    </Button>
                  ) : !guest && !coming ? (
                    <Button size="sm" onClick={() => setBooking(r)}>Book</Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="hosp-area">
        <h2 className="hosp-h2">Coming up</h2>
        {live.filter((b) => b.status === "booked").length === 0 ? <p className="field-label">No bookings in the next 30 days.</p> : null}
        <ul className="hosp-list">
          {live
            .filter((b) => b.status === "booked")
            .map((b) => (
              <li key={b.id} className="hosp-booking">
                <div>
                  <strong>{day(b.check_in)}</strong> · {b.guest_name} · room {b.room_name} · {b.nights} night{b.nights > 1 ? "s" : ""}
                  <p className="hosp-muted">
                    {[STATUS[b.status], b.source === "website" ? "from website" : "", b.phone,
                      b.deposit_paid_cents ? `deposit ${formatMoney(b.deposit_paid_cents)} paid` : ""].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <div className="hosp-inline">
                  {b.deposit_paid_cents !== undefined ? (
                    <Button size="sm" disabled={busy === b.id} onClick={() => setDeposit({ booking: b, amount: centsToAmountInput(b.rate_cents) })}>
                      Take deposit
                    </Button>
                  ) : null}
                  {b.check_in <= today ? (
                    <Button size="sm" variant="primary" disabled={busy === b.id} onClick={() => void act(b.id, () => api.post(`${H}/bookings/${b.id}/check-in`))}>
                      Check in
                    </Button>
                  ) : null}
                  <Button size="sm" variant="ghost" disabled={busy === b.id} onClick={() => void act(b.id, () => api.patch(`${H}/bookings/${b.id}`, { status: "cancelled" }))}>
                    Cancel
                  </Button>
                </div>
              </li>
            ))}
        </ul>
      </section>

      {editRoom ? <RoomEditor room={editRoom === "new" ? null : editRoom} onClose={() => setEditRoom(null)} onSaved={() => { setEditRoom(null); load(); }} /> : null}
      {booking && rooms ? (
        <BookingForm rooms={rooms} room={booking === "any" ? null : booking} onClose={() => setBooking(null)} onSaved={() => { setBooking(null); load(); }} />
      ) : null}
      {deposit ? (
        <Modal title={`Deposit from ${deposit.booking.guest_name}`} onClose={() => setDeposit(null)}>
          <form className="hosp-form" onSubmit={(e) => { e.preventDefault(); void takeDeposit(deposit.booking, deposit.amount); }}>
            <FieldWrap label="Amount" hint="Paid at the till now; check-out charges only what's left of the room.">
              <Input autoFocus required inputMode="decimal" value={deposit.amount} onChange={(e) => setDeposit({ ...deposit, amount: e.target.value })} />
            </FieldWrap>
            <Button type="submit" variant="primary" busy={busy === deposit.booking.id}>Take payment</Button>
          </form>
        </Modal>
      ) : null}
      {folio ? (
        <Modal title={`${folio.booking.guest_name}, room ${folio.booking.room_name}`} onClose={() => setFolio(null)}>
          <ul className="hosp-list">
            {folio.lines.map((l, i) => (
              <li key={i} className="hosp-folio-line">
                <span>{l.quantity > 1 && !/\bnights?\b/.test(l.description) ? `${l.quantity}× ` : ""}{l.description}</span>
                <span className="hosp-num">{formatMoney(l.quantity * l.unit_price_cents)}</span>
              </li>
            ))}
            <li className="hosp-folio-line">
              <strong>Total</strong>
              <strong className="hosp-num">{formatMoney(folio.total_cents)}</strong>
            </li>
          </ul>
          {folio.booking.paid_at ? <p className="field-label">Paid ({folio.booking.invoice_number}).</p> : null}
          <div className="hosp-inline">
            {!folio.booking.paid_at ? (
              <Button variant="primary" onClick={() => payAtTill(folio)}>Take payment</Button>
            ) : null}
            <Button
              variant={folio.booking.paid_at ? "primary" : "secondary"}
              disabled={busy === folio.booking.id}
              onClick={() => void act(folio.booking.id, async () => {
                await api.post(`${H}/bookings/${folio.booking.id}/check-out`);
                setFolio(null);
              })}
            >
              {folio.booking.paid_at ? "Check out" : "Check out unpaid"}
            </Button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

function RoomEditor({ room, onClose, onSaved }: { room: Room | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(room?.name ?? "");
  const [type, setType] = useState(room?.room_type ?? "");
  const [rate, setRate] = useState(room ? centsToAmountInput(room.rate_cents) : "");
  const [sleeps, setSleeps] = useState(String(room?.sleeps ?? 2));
  const [description, setDescription] = useState(room?.description ?? "");
  const [listed, setListed] = useState(room?.listed ?? false);
  const [photos, setPhotos] = useState(room?.photos ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body = { name: name.trim(), room_type: type.trim(), rate_cents: amountInputToCents(rate), sleeps: Number(sleeps) || 2, description: description.trim(), listed };
    try {
      if (room) await api.put(`${H}/rooms/${room.id}`, body);
      else await api.post(`${H}/rooms`, body);
      onSaved();
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!room) return;
    setBusy(true);
    try {
      await api.del(`${H}/rooms/${room.id}`);
      onSaved();
    } catch (err) {
      setError(msg(err));
      setBusy(false);
    }
  }
  async function outOfOrder() {
    if (!room) return;
    setBusy(true);
    try {
      await api.post(`${H}/rooms/${room.id}/housekeeping`, { housekeeping: room.housekeeping === "out_of_order" ? "dirty" : "out_of_order" });
      onSaved();
    } catch (err) {
      setError(msg(err));
      setBusy(false);
    }
  }
  return (
    <Modal title={room ? `Room ${room.name}` : "Add a room"} onClose={onClose}>
      <form className="hosp-form" onSubmit={(e) => void save(e)}>
        {error ? <div className="error-banner" role="alert">{error}</div> : null}
        <div className="hosp-row">
          <FieldWrap label="Room" required>
            <Input autoFocus required value={name} maxLength={60} placeholder="101" onChange={(e) => setName(e.target.value)} />
          </FieldWrap>
          <FieldWrap label="Type">
            <Input value={type} maxLength={60} placeholder="Double" onChange={(e) => setType(e.target.value)} />
          </FieldWrap>
          <FieldWrap label="Rate a night" required>
            <Input required inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
          </FieldWrap>
          <FieldWrap label="Sleeps">
            <Input type="number" min={1} max={50} value={sleeps} onChange={(e) => setSleeps(e.target.value)} />
          </FieldWrap>
        </div>
        <FieldWrap label="Description">
          <Textarea rows={2} value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} />
        </FieldWrap>
        <label className="hosp-check">
          <Checkbox checked={listed} onChange={(e) => setListed(e.target.checked)} /> Show on website (guests can ask to book it)
        </label>
        {room?.photos ? <Photos what="rooms" id={room.id} name={`Room ${room.name}`} photos={photos} onChange={setPhotos} /> : null}
        <div className="hosp-inline">
          <Button type="submit" variant="primary" busy={busy}>Save</Button>
          {room ? (
            <Button variant="ghost" disabled={busy} onClick={() => void outOfOrder()}>
              {room.housekeeping === "out_of_order" ? "Back in use" : "Out of order"}
            </Button>
          ) : null}
          {room ? <Button variant="ghost" disabled={busy} onClick={() => void remove()}>Remove room</Button> : null}
        </div>
      </form>
    </Modal>
  );
}

function BookingForm({ rooms, room, onClose, onSaved }: { rooms: Room[]; room: Room | null; onClose: () => void; onSaved: () => void }) {
  const today = isoDay();
  const [roomId, setRoomId] = useState(room?.id ?? rooms[0]?.id ?? "");
  const [guest, setGuest] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [guests, setGuests] = useState("1");
  const [checkIn, setCheckIn] = useState(today);
  const [checkOut, setCheckOut] = useState(addDays(today, 1));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post(`${H}/bookings`, {
        room_id: roomId, guest_name: guest.trim(), phone: phone.trim(), email: email.trim(), guests: Number(guests) || 1,
        check_in: checkIn, check_out: checkOut, note: note.trim(),
      });
      onSaved();
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="New booking" onClose={onClose}>
      <form className="hosp-form" onSubmit={(e) => void save(e)}>
        {error ? <div className="error-banner" role="alert">{error}</div> : null}
        <div className="hosp-row">
          <FieldWrap label="Room" required>
            <Select value={roomId} onChange={(e) => setRoomId(e.target.value)}>
              {rooms.map((r) => <option key={r.id} value={r.id}>{`${r.name}${r.room_type ? `, ${r.room_type}` : ""}`}</option>)}
            </Select>
          </FieldWrap>
          <FieldWrap label="Check in" required>
            <Input type="date" required value={checkIn} onChange={(e) => {
              setCheckIn(e.target.value);
              if (checkOut <= e.target.value) setCheckOut(addDays(e.target.value, 1));
            }} />
          </FieldWrap>
          <FieldWrap label="Check out" required>
            <Input type="date" required min={addDays(checkIn, 1)} value={checkOut} onChange={(e) => setCheckOut(e.target.value)} />
          </FieldWrap>
          <FieldWrap label="Guests">
            <Input type="number" min={1} max={50} value={guests} onChange={(e) => setGuests(e.target.value)} />
          </FieldWrap>
        </div>
        <div className="hosp-row">
          <FieldWrap label="Guest's name" required>
            <Input required autoFocus autoComplete="off" value={guest} maxLength={120} onChange={(e) => setGuest(e.target.value)} />
          </FieldWrap>
          <FieldWrap label="Phone">
            <Input type="tel" autoComplete="off" value={phone} maxLength={30} onChange={(e) => setPhone(e.target.value)} />
          </FieldWrap>
          <FieldWrap label="Email">
            <Input type="email" autoComplete="off" spellCheck={false} value={email} maxLength={200} onChange={(e) => setEmail(e.target.value)} />
          </FieldWrap>
        </div>
        <FieldWrap label="Note">
          <Input value={note} maxLength={1000} placeholder="Late arrival, airport pickup" onChange={(e) => setNote(e.target.value)} />
        </FieldWrap>
        <Button type="submit" variant="primary" busy={busy}>Book</Button>
      </form>
    </Modal>
  );
}
