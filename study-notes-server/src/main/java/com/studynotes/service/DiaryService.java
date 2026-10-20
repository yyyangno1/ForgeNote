package com.studynotes.service;

import com.baomidou.mybatisplus.core.metadata.IPage;
import com.studynotes.dto.DiaryDTO;
import com.studynotes.entity.Diary;

import java.time.LocalDate;
import java.util.List;

public interface DiaryService {
    Diary saveOrUpdateDiary(Long userId, DiaryDTO dto);
    Diary getDiaryByDate(Long userId, LocalDate date);
    IPage<Diary> getDiaryList(Long userId, Integer page, Integer size);
    List<LocalDate> getDiaryCalendar(Long userId, Integer year, Integer month);
    void deleteDiary(Long userId, Long id);
    List<Diary> searchDiary(Long userId, String keyword);
}
