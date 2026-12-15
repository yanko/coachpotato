/*
 * OPS-6 controls. Built twice for x86-64:
 *   -mavx2  -> /avx2: one 256-bit integer add (vpaddd ymm, AVX2) on runtime data. Under a CPU
 *              model without AVX2 it must die with SIGILL (exit 132): the negative control.
 *   default -> /sse2: the same arithmetic on the SSE2 baseline; must exit 0 everywhere.
 * `volatile` keeps the compiler from folding the work into a constant.
 */
#include <stdio.h>
#ifdef __AVX2__
#include <immintrin.h>
#endif

int main(void) {
  volatile int seed = 20;
#ifdef __AVX2__
  __m256i a = _mm256_set1_epi32(seed);
  __m256i b = _mm256_set1_epi32(seed + 2);
  __m256i c = _mm256_add_epi32(a, b);
  volatile int out = _mm256_extract_epi32(c, 3);
  printf("avx2 ok %d\n", out);
#else
  volatile int out = seed + seed + 2;
  printf("sse2 ok %d\n", out);
#endif
  return out == 42 ? 0 : 1;
}
