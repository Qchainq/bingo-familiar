// Cómo llega el estado de la sala: entero la primera vez ("roomUpdate") y después solo lo que
// cambió ("roomChange"). Con mala señal es lo que hace que la balota salga a tiempo.
// Quien se conecta con `auth: { changes: true }` avisa que sabe juntar esos cambios.
export function followRoom(socket, show) {
  let last = null;
  // Se entrega una copia: la página le anota cosas propias a la sala que muestra.
  const tell = () => show(JSON.parse(JSON.stringify(last)));
  socket.on('roomUpdate', (room) => { last = room; tell(); });
  socket.on('roomChange', (changed) => { last = Object.assign({}, last, changed); tell(); });
}
