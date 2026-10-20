package com.studynotes.utils;

import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class JwtUtilsTest {

    @Test
    void shouldGenerateAndValidateToken() {
        JwtUtils jwtUtils = new JwtUtils();
        ReflectionTestUtils.setField(jwtUtils, "secret", "a-very-long-test-secret-that-has-at-least-32-characters");
        ReflectionTestUtils.setField(jwtUtils, "expiration", 60_000L);

        String token = jwtUtils.generateToken(7L, "student");

        assertTrue(jwtUtils.validateToken(token));
        assertEquals(7L, jwtUtils.getUserIdFromToken(token));
    }
}
