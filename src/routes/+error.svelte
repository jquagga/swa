<script lang="ts">
  import { page } from "$app/state";
</script>

<svelte:head>
  <title>Error — Simple Weather</title>
</svelte:head>

<div class="shell">
  <section class="card mx-auto mt-8 max-w-md" role="alert">
    <h1 class="mt-0 text-2xl">
      {page.status === 404 ? "Page not found" : "Something went wrong"}
    </h1>
    <p class="meta">{page.status} — {page.error?.message}</p>
    <a class="btn mt-4" href="/">Back to Simple Weather</a>
  </section>
</div>
