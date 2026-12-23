export function EmptyPage(props: { title: string; message: string }) {
  return (
    <section>
      <h1 class="text-title font-semibold">{props.title}</h1>
      <p class="mt-1 text-muted">{props.message}</p>
    </section>
  );
}
