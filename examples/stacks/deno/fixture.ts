import Queue from "npm:yocto-queue@1.2.1";

Deno.test("addition", () => {
  const queue = new Queue<number>();
  queue.enqueue(2 + 2);
  if (queue.dequeue() !== 4) throw Error("addition");
});
