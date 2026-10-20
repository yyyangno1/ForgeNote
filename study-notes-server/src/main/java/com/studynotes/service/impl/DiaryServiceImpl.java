package com.studynotes.service.impl;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.IPage;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.studynotes.common.BusinessException;
import com.studynotes.dto.DiaryDTO;
import com.studynotes.entity.Diary;
import com.studynotes.mapper.DiaryMapper;
import com.studynotes.service.DiaryService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.YearMonth;
import java.util.List;

@Service
public class DiaryServiceImpl implements DiaryService {

    @Autowired
    private DiaryMapper diaryMapper;

    @Override
    public Diary saveOrUpdateDiary(Long userId, DiaryDTO dto) {
        if (dto.getDiaryDate() == null) {
            dto.setDiaryDate(LocalDate.now());
        }

        LambdaQueryWrapper<Diary> wrapper = new LambdaQueryWrapper<>();
        wrapper.eq(Diary::getUserId, userId)
               .eq(Diary::getDiaryDate, dto.getDiaryDate());
        Diary existing = diaryMapper.selectOne(wrapper);

        if (existing != null) {
            existing.setTitle(dto.getTitle());
            existing.setContent(dto.getContent());
            existing.setSummary(dto.getSummary());
            existing.setUpdatedAt(LocalDateTime.now());
            diaryMapper.updateById(existing);
            return existing;
        } else {
            Diary diary = new Diary();
            diary.setUserId(userId);
            diary.setDiaryDate(dto.getDiaryDate());
            diary.setTitle(dto.getTitle());
            diary.setContent(dto.getContent());
            diary.setSummary(dto.getSummary());
            diary.setCreatedAt(LocalDateTime.now());
            diary.setUpdatedAt(LocalDateTime.now());
            diaryMapper.insert(diary);
            return diary;
        }
    }

    @Override
    public Diary getDiaryByDate(Long userId, LocalDate date) {
        LambdaQueryWrapper<Diary> wrapper = new LambdaQueryWrapper<>();
        wrapper.eq(Diary::getUserId, userId)
               .eq(Diary::getDiaryDate, date);
        return diaryMapper.selectOne(wrapper);
    }

    @Override
    public IPage<Diary> getDiaryList(Long userId, Integer page, Integer size) {
        Page<Diary> pageParam = new Page<>(page, size);
        LambdaQueryWrapper<Diary> wrapper = new LambdaQueryWrapper<>();
        wrapper.eq(Diary::getUserId, userId)
               .orderByDesc(Diary::getDiaryDate);
        return diaryMapper.selectPage(pageParam, wrapper);
    }

    @Override
    public List<LocalDate> getDiaryCalendar(Long userId, Integer year, Integer month) {
        YearMonth yearMonth = YearMonth.of(year, month);
        LocalDate startDate = yearMonth.atDay(1);
        LocalDate endDate = yearMonth.atEndOfMonth();
        return diaryMapper.selectDiaryDatesByMonth(userId, startDate, endDate);
    }

    @Override
    public void deleteDiary(Long userId, Long id) {
        Diary diary = diaryMapper.selectById(id);
        if (diary == null) {
            throw new BusinessException("日记不存在");
        }
        if (!diary.getUserId().equals(userId)) {
            throw new BusinessException(403, "无权操作");
        }
        diaryMapper.deleteById(id);
    }

    @Override
    public List<Diary> searchDiary(Long userId, String keyword) {
        LambdaQueryWrapper<Diary> wrapper = new LambdaQueryWrapper<>();
        wrapper.eq(Diary::getUserId, userId)
               .and(w -> w.like(Diary::getTitle, keyword)
                          .or()
                          .like(Diary::getContent, keyword)
                          .or()
                          .like(Diary::getSummary, keyword))
               .orderByDesc(Diary::getDiaryDate);
        return diaryMapper.selectList(wrapper);
    }
}
