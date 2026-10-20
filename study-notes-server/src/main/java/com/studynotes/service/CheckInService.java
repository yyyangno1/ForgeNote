package com.studynotes.service;

import com.studynotes.entity.CheckIn;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;

public interface CheckInService {
    CheckIn checkIn(Long userId, LocalDate date);
    boolean isCheckedInToday(Long userId);
    Map<String, Object> getCheckInStats(Long userId);
    List<LocalDate> getCheckInCalendar(Long userId, Integer year, Integer month);
}
