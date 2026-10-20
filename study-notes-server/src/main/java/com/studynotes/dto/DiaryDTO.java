package com.studynotes.dto;

import lombok.Data;
import jakarta.validation.constraints.Size;
import java.time.LocalDate;

@Data
public class DiaryDTO {
    private LocalDate diaryDate;
    @Size(max = 200, message = "标题不能超过200个字符")
    private String title;
    private String content;
    @Size(max = 10000, message = "复盘不能超过10000个字符")
    private String summary;
}
