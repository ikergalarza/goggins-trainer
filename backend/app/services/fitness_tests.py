"""Cómo se marca un test físico (VAM, 5 km…) para que el atleta lo vea.

La app destaca como test cualquier entreno cuyas `instructions` empiecen por «TEST»
(frontend/src/components/workoutMeta.ts → testName). Sin esa marca, un test de 5 km
salía como un «Tempo» más y pasaba desapercibido.
"""

PROMPT_RULE = (
    "TESTS (VAM, 5 km, umbral de 20', etc.): si programas uno, sus `instructions` EMPIEZAN por «TEST» y su "
    "nombre (p. ej. «TEST VAM: …», «TEST 5 KM: …») y piden apuntar el resultado en Marcas. Así la app lo "
    "destaca; un test nunca va camuflado como un entreno normal."
)
